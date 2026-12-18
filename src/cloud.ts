import { friendRequests } from './request.ts'
import { HubConnectionBuilder, HttpTransportType, LogLevel } from '@microsoft/signalr'
import { contacts, notice, classify, type State } from './policy.ts'
import type { Logger } from 'pino'

const api = 'https://api.resonite.com'
export function cloud(user: string, token: string, log: Logger, changed: () => void) {
  const headers = { Authorization: 'res ' + user + ':' + token }
  const hub = new HubConnectionBuilder().withUrl(api + '/hub', {
    headers, skipNegotiation: true, transport: HttpTransportType.WebSockets
  }).configureLogging(LogLevel.None).build()
  const request = friendRequests(user, headers, payload => hub.invoke('UpdateContact', payload))
  let friends: Set<string> | undefined
  const states = new Map<string, State>()
  const seen = new Map<string,number>()
  let wanted = new Set<string>()
  let generation = 0
  let connected = false
  let nextStart = 0
  let failures = 0
  let nextRefresh = 0
  let pending = false
  let closed = false
  function invalidate() {
    generation++
    friends = undefined
    states.clear()
    seen.clear()
    changed()
  }
  hub.onclose(() => {
    connected = false
    invalidate()
    log.warn('SignalR disconnected')
  })
  hub.on('ReceiveStatusUpdate', raw => {
    const event = notice.safeParse(raw)
    if (!event.success) return
    const { userId, onlineStatus } = event.data
    if (!wanted.has(userId) || !friends?.has(userId)) return
    const state = classify(onlineStatus)
    if (state) { states.set(userId, state); seen.set(userId, Date.now()) }
    else states.delete(userId)
    changed()
  })
  async function refresh(ids: string[]) {
    const allowed = new Set(ids)
    for (const id of states.keys()) if (!allowed.has(id) || Date.now() - (seen.get(id) ?? 0) > 180000) {
      states.delete(id)
      seen.delete(id)
      changed()
    }
    const added = ids.some(id => !wanted.has(id))
    wanted = allowed
    if (added) nextRefresh = 0
    if (pending || closed || Date.now() < nextStart) return
    pending = true
    try {
      if (!connected) {
        await hub.start()
        connected = true
        failures = nextStart = nextRefresh = 0
        log.info('SignalR connected')
      }
      if (Date.now() < nextRefresh) return
      const epoch = generation
      const response = await fetch(api + '/users/' + user + '/contacts', {
        headers, redirect: 'error', signal: AbortSignal.timeout(15000)
      })
      if (!response.ok) {
        log.warn({ status: response.status }, 'Contacts unavailable; check session token')
        throw new Error('contacts')
      }
      const current = contacts.parse(await response.json())
      if (generation !== epoch || closed) return
      friends = current
      for (const id of states.keys()) if (!current.has(id)) states.delete(id)
      changed()
      for (const id of ids) {
        if (epoch !== generation || closed) return
        if (current.has(id) && wanted.has(id)) await hub.send('RequestStatus', id, true)
      }
      nextRefresh = [...wanted].some(id => !allowed.has(id)) ? 0 : Date.now() + 60000
      failures = 0
    } catch {
      invalidate()
      nextStart = Date.now() + Math.min(300000, 5000 * 2 ** failures++)
      log.warn('Resonite sync failed; retry scheduled. Verify session and network.')
      await hub.stop().catch(() => {})
      connected = false
    } finally { pending = false }
  }
  return {
    async requestFriend(id: string, dry: boolean, active: () => boolean) {
      if (!connected || closed) return 'unknown' as const
      const result = await request(id, dry, active)
      nextRefresh = 0
      return result
    },
    refresh, states, get friends() { return friends },
    async stop() { closed = true; await hub.stop() }
  }
}
