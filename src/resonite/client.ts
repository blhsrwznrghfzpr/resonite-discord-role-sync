import { fetchUsername } from './users.ts'
import { HubConnectionBuilder, HttpTransportType, LogLevel } from '@microsoft/signalr'
import { api, authorization } from './api.ts'
import { fetchContacts, friendRequests, mutualFriends } from './contacts.ts'
import { pollInterval, trackPresence, type LastPresence } from './presence.ts'
import { sessionKeeper } from './session.ts'
import { uid, type Logger, type RequestFriend } from './types.ts'

type ClientOptions = {
  userId: string
  token: string
  history?: LastPresence
  log: Logger
  onChange: () => void
}

export type ResoniteClient = ReturnType<typeof createResoniteClient>

export function createResoniteClient({ userId, token, log, onChange, history = new Map() }: ClientOptions) {
  uid.parse(userId)
  if (!token) throw Error('Missing Resonite session token')
  const headers = authorization(userId, token)
  const hub = new HubConnectionBuilder().withUrl(api + '/hub', {
    headers, skipNegotiation: true, transport: HttpTransportType.WebSockets
  }).configureLogging(LogLevel.None).build()
  const request = friendRequests(userId, headers, payload => hub.invoke('UpdateContact', payload))
  const names = new Map<string, string>()
  const presence = trackPresence(onChange, history)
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
  let pending = false
  let closed = false

  function disconnect() {
    generation++
    connected = false
    names.clear()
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
    const enabled = new Set(ids)
    for (const id of names.keys()) if (!enabled.has(id)) names.delete(id)
    if (presence.watch(ids)) contactsChanged = true
    const now = Date.now()
    const recovery = !connected || interrupted
    const sweep = nextRefresh !== 0 && now >= nextRefresh
    if (pending || now < nextStart || (!recovery && !sweep && !contactsChanged)) return
    pending = true
    const epoch = generation
    contactsChanged = false
    interrupted = false

    try {
      if (!connected) {
        await hub.start()
        if (generation !== epoch) return
        connected = true
        failures = nextStart = 0
        log.info('SignalR connected')
      }
      const contacts = await fetchContacts(userId, headers, log)
      const current = mutualFriends(contacts)
      if (generation !== epoch) return
      names.clear()
      for (const c of contacts) {
        if (current.has(c.id) && presence.isWatched(c.id) && c.contactUsername?.trim()) {
          names.set(c.id, c.contactUsername.trim())
        }
      }
      presence.setFriends(current)
      const pollStartedAt = Date.now()
      if (recovery) for (const id of enabled) presence.restoreOffline(id)
      for (const id of enabled) {
        if (epoch !== generation) return
        // Adding a member must not poll everyone again or postpone the next sweep.
        if (recovery && !sweep && presence.getPresence(id).state === 'offline') continue
        const complete = presence.startRequest(id, recovery || sweep)
        if (!complete) continue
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
      // Keep the sweep due if even the last request lost its connection.
      if (epoch !== generation || interrupted) return
      if (nextRefresh === 0 || sweep) nextRefresh = pollStartedAt + pollInterval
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
    const result = await request(id, () => epoch === generation && active())
    contactsChanged = true
    return result
  }

  async function stop() {
    if (closed) return
    closed = true
    clearInterval(renewal)
    disconnect()
    await hub.stop()
  }

  return { refresh, interrupt, requestFriend, getUsername: (id: string) => fetchUsername(id, headers, 3000), getPresence: presence.getPresence, stop,
    contactName: (id: string) => names.get(id),
    forget(id: string) { names.delete(id); presence.forget(id) },
    getDiagnostics: presence.getDiagnostics, takeMetrics: presence.takeMetrics }
}
