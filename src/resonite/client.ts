import type { Metrics } from '../metrics.ts'
import { fetchUsername } from './users.ts'
import { HubConnectionBuilder, HttpTransportType, LogLevel } from '@microsoft/signalr'
import { api, authorization } from './api.ts'
import { fetchContacts, friendRequests, mutualFriends } from './contacts.ts'
import { trackPresence, type LastPresence } from './presence.ts'
import { sessionKeeper } from './session.ts'
import { uid, type Contact, type Logger, type RequestFriend } from './types.ts'

type ClientOptions = {
  userId: string
  token: string
  history?: LastPresence
  names?: Pick<Map<string,string>, 'get'> & {set(id:string, name:string):void}
  metrics?: Metrics
  log: Logger
  onChange: () => void
}

export type ResoniteClient = ReturnType<typeof createResoniteClient>

export function createResoniteClient({ userId, token, log, metrics, onChange, history = new Map(), names = new Map() }: ClientOptions) {
  uid.parse(userId)
  if (!token) throw Error('Missing Resonite session token')
  const headers = authorization(userId, token)
  const hub = new HubConnectionBuilder().withUrl(api + '/hub', {
    headers, skipNegotiation: true, transport: HttpTransportType.WebSockets
  }).configureLogging(LogLevel.None).build()
  let contacts: Map<string,Contact> | undefined
  let friends = new Set<string>()
  const request = friendRequests(userId, headers, payload => {
    metrics?.count('other')
    return hub.invoke('UpdateContact', payload)
  }, id => contacts?.get(id))

  async function getUsername(id: string) {
    const name = names.get(id) ?? await fetchUsername(id, headers, 3000)
    names.set(id, name)
    return name
  }
  const presence = trackPresence(onChange, history, metrics)
  const renew = sessionKeeper(userId, token, log)
  void renew()
  const renewal = setInterval(renew, 60000).unref()

  let generation = 0
  let connected = false
  let connectedBefore = false
  let nextStart = 0
  let failures = 0
  const contactInterval = 30 * 60000
  let nextRefresh: number | undefined
  let interrupted = false
  let watchedIds: readonly string[] = []
  let contactsChanged = false
  let pending = false
  let closed = false

  function disconnect() {
    generation++
    connected = false
    presence.setFriends(undefined)
  }
  hub.onclose(() => {
    if (closed) return
    disconnect()
    log.warn('SignalR disconnected')
  })
  hub.on('ReceiveStatusUpdate', presence.receive)

  function interrupt() {
    interrupted = true
    // Discard pending silence timers before the first tick after a gap.
    presence.setFriends(undefined)
  }

  async function refresh(ids: readonly string[]) {
    if (closed) return
    watchedIds = ids
    if (presence.watch(ids)) contactsChanged = true
    const now = Date.now()
    if (pending || now < nextStart) return
    pending = true
    const epoch = generation
    try {
      if (!connected) {
        await hub.start()
        if (generation !== epoch) return
        if (connectedBefore) metrics?.count('reconnect')
        connectedBefore = connected = true
        log.info('SignalR connected')
        contactsChanged = true
      }
      const waiting = watchedIds.some(id => !friends.has(id))
      if (!waiting) nextRefresh = undefined
      else nextRefresh ??= now + contactInterval
      if (!contacts || (nextRefresh !== undefined && now >= nextRefresh)) {
        if (presence.reserveAutomatic()) {
          nextRefresh = now + contactInterval
          const list = await fetchContacts(userId, headers, log)
          if (closed) return
          contacts = new Map(list.map(c => [c.id,c]))
          friends = mutualFriends(list)
          if (!watchedIds.some(id => !friends.has(id))) nextRefresh = undefined
          contactsChanged = true
          if (generation !== epoch) return
        } else if (!contacts) return
      }
      if (contactsChanged || interrupted) {
        contactsChanged = interrupted = false
        for (const id of watchedIds) {
          const name = contacts.get(id)?.contactUsername?.trim()
          if (name) names.set(id,name)
        }
        presence.setFriends(friends)
      }
      while (epoch === generation && !interrupted && !contactsChanged) {
        const task = presence.nextRequest()
        if (!task) break
        const {id, complete} = task
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const result = await Promise.race([
            hub.invoke('RequestStatus', id, true),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(Error('Status request timed out')), 15000)
            })
          ])
          if (result === false) throw Error('Status request rejected')
          if (epoch === generation) complete(true)
        } catch (error) {
          if (epoch === generation) complete(false)
          throw error
        } finally { clearTimeout(timer) }
      }
      if (epoch !== generation || interrupted) return
      failures = 0
    } catch {
      if (generation !== epoch) return
      disconnect()
      nextStart = Date.now() + Math.min(300000, 5000 * 2 ** failures++)
      log.warn('Resonite sync failed; retry scheduled. Verify session and network.')
      await hub.stop().catch(() => {})
    } finally { pending = false }
  }

  const requestFriend: RequestFriend = async (id, active) => {
    if (!connected || closed || !contacts) return 'unknown'
    const epoch = generation
    const entry = contacts.get(id)
    const name = entry?.contactUsername?.trim()
    if (name) names.set(id,name)
    const result = await request(id, () => epoch === generation && active())
    // Avoid duplicate requests until the next snapshot confirms mutual acceptance.
    if ((result === 'sent' || result === 'accepted') && contacts.get(id) === entry) {
      contacts.set(id, {...entry, id, contactStatus:'Accepted', isAccepted:false})
    }
    return result
  }

  async function stop() {
    if (closed) return
    closed = true
    clearInterval(renewal)
    disconnect()
    await hub.stop()
  }

  return { refresh, interrupt, activate:presence.activate, requestFriend, getUsername, getPresence: presence.getPresence, stop,
    contactName: (id: string) => names.get(id),
    forget(id: string) { presence.forget(id) },
    queue: presence.queue, getDiagnostics: presence.getDiagnostics, takeMetrics: presence.takeMetrics }
}
