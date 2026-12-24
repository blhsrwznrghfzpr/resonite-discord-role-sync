import type { Metrics } from '../metrics.ts'
import { fetchUsername } from './users.ts'
import { HubConnectionBuilder, HttpTransportType, LogLevel } from '@microsoft/signalr'
import { api, authorization } from './api.ts'
import { fetchContacts, friendRequests, mutualFriends } from './contacts.ts'
import { trackPresence, type LastPresence } from './presence.ts'
import { sessionKeeper } from './session.ts'
import { uid, type Logger, type RequestFriend } from './types.ts'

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
  let snapshot: Awaited<ReturnType<typeof fetchContacts>> | undefined
  let reading: ReturnType<typeof fetchContacts> | undefined
  function readContacts() {
    return reading ??= fetchContacts(userId, headers, log).finally(() => { reading = undefined })
  }
  const request = friendRequests(userId, headers, payload => {
    metrics?.count('other')
    return hub.invoke('UpdateContact', payload)
  }, readContacts)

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
  let nextStart = 0
  let failures = 0
  let nextRefresh = 0
  let interrupted = false
  let contactsChanged = false
  let userRefresh = false
  let pending = false
  let closed = false

  function disconnect() {
    generation++
    connected = false
    userRefresh = false
    snapshot = undefined
    presence.setFriends(undefined)
  }
  hub.onclose(() => {
    if (closed) return
    disconnect()
    log.warn('SignalR disconnected')
  })
  hub.on('ReceiveStatusUpdate', presence.receive)

  function interrupt() {
    snapshot = undefined
    interrupted = true
    // Discard pending silence timers before the first tick after a gap.
    presence.setFriends(undefined)
  }

  async function refresh(ids: readonly string[]) {
    if (closed) return
    if (presence.watch(ids)) contactsChanged = true
    const now = Date.now()
    if (pending || now < nextStart) return
    pending = true
    const epoch = generation
    try {
      if (!connected) {
        await hub.start()
        if (generation !== epoch) return
        connected = true
        log.info('SignalR connected')
        contactsChanged = true
      }
      if (contactsChanged || interrupted || now >= nextRefresh) {
        if (!snapshot && !userRefresh && !presence.reserveAutomatic()) return
        userRefresh = contactsChanged = interrupted = false
        const contacts = snapshot ?? await readContacts()
        snapshot = undefined
        if (generation !== epoch || interrupted) return
        const current = mutualFriends(contacts)
        const enabled = new Set(ids)
        for (const c of contacts) {
          if (enabled.has(c.id) && c.contactUsername?.trim()) names.set(c.id, c.contactUsername.trim())
        }
        presence.setFriends(current)
        const waiting = ids.some(id => !current.has(id))
        nextRefresh = Date.now() + (waiting ? 5 : 30) * 60000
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
    if (!connected || closed) return 'unknown'
    const epoch = generation
    const result = await request(id, () => epoch === generation && active(), contacts => {
      if (epoch !== generation || !active()) return
      const contact = contacts.find(c => c.id === id)
      if (contact?.contactStatus !== 'Accepted') return
      snapshot = contacts
      const name = contact.contactUsername?.trim()
      if (name) names.set(id,name)
    })
    if (result !== 'mutual' && result !== 'pending') snapshot = undefined
    if (epoch === generation && active() && ['accepted','sent','mutual','pending'].includes(result)) {
      contactsChanged = userRefresh = true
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
