import { notice, type Presence, type State } from './types.ts'

export function classify(value: string): State | undefined {
  switch (value.toLowerCase()) {
    case 'online': case 'away': case 'busy': case 'sociable': return 'online'
    case 'invisible': case 'offline': return 'offline'
  }
}

export type PresenceDiagnostics = {
  requestedAt?: number
  receivedAt?: number
  reason?: 'unsupported' | 'disconnected' | 'inferredOffline' | 'saved' | 'silent'
}

export type LastPresence = {
  get(id: string): State | undefined
  set(id: string, state: State): void
  delete(id: string): void
  loadWindow?(): number[]
  saveWindow?(times:number[]): void
  lastAttempt?(id:string): number | undefined
  attempted?(id:string, at:number): void
}

type Entry = PresenceDiagnostics & {
  state?: State
  poll?: { deadline?: number }
  silentAt?: number
  priority?: boolean
  attempted?: number
}

function cancel(entry: Entry) {
  entry.poll = undefined
  entry.silentAt = undefined
}

function counters() {
  return { sent:0, sendFailed:0, valid:0, unsupported:0, malformed:0 }
}

export function trackPresence(onChange: () => void, history: LastPresence = new Map()) {
  let friends: Set<string> | undefined
  const watched = new Map<string, Entry>()
  let counts = counters()
  const minute = 60000
  const attempts = history.loadWindow?.() ?? []
  const windowMs = 5 * minute
  let deferOfflineUntil = 0
  let slot = 0
  const activations = new Set<string>()
  function activate(id: string) {
    activations.add(id)
  }

  function watch(ids: readonly string[]) {
    const allowed = new Set(ids)
    let added = false
    for (const id of allowed) {
      if (watched.has(id)) continue
      const state = history.get(id)
      const attempted = history.lastAttempt?.(id) ?? (state === 'offline' ? Date.now() : undefined)
      watched.set(id, {state, attempted, reason:state ? 'saved' : undefined, priority:state !== 'offline'})
      added = true
    }
    const now = Date.now()
    for (const [id, entry] of watched) {
      if (!allowed.has(id)) { forget(id); continue }
      if (entry.poll?.deadline === undefined || now < entry.poll.deadline) continue
      entry.poll = undefined
      if (now - entry.requestedAt! > minute) { cancel(entry); continue }
      if (entry.state === 'offline') continue
      if (entry.silentAt === undefined) {
        entry.silentAt = entry.requestedAt
        entry.reason = 'silent'
      } else if (entry.requestedAt! - entry.silentAt >= 5 * minute) {
        entry.state = 'offline'
        entry.reason = 'inferredOffline'
        entry.silentAt = undefined
        history.set(id, 'offline')
        onChange()
      }
    }
    return added
  }

  function setFriends(current: Set<string> | undefined) {
    const recovery = !friends && current
    if (recovery) deferOfflineUntil = Date.now() + windowMs
    friends = current
    for (const [id, entry] of watched) {
      if (!current) {
        cancel(entry)
        entry.reason = 'disconnected'
      } else if (!current.has(id)) {
        history.delete(id)
        watched.set(id, {priority:true})
      } else if (recovery) {
        entry.priority = entry.state !== 'offline'
        if (entry.reason === 'disconnected') entry.reason = entry.state ? 'saved' : undefined
      }
    }
    onChange()
  }

  function receive(raw: unknown) {
    const event = notice.safeParse(raw)
    if (!event.success) {
      counts.malformed++
      if (raw && typeof raw === 'object' && 'userId' in raw && typeof raw.userId === 'string') {
        const entry = watched.get(raw.userId)
        if (entry) cancel(entry)
      }
      return
    }
    const { userId, onlineStatus } = event.data
    const entry = watched.get(userId)
    if (!entry || !friends?.has(userId)) return
    cancel(entry)
    const state = classify(onlineStatus)
    if (!state) {
      entry.reason = 'unsupported'
      counts.unsupported++
      return
    }
    activations.delete(userId)
    counts.valid++
    entry.receivedAt = Date.now()
    entry.reason = undefined
    entry.priority = false
    if (state === entry.state) return
    entry.state = state
    history.set(userId, state)
    onChange()
  }

  // Each successful activation can bypass the automatic budget once.
  // Every fifth slot prefers offline users. Unused slots go to the other group.
  function nextRequest() {
    const now = Date.now()
    if (!friends) return
    for (const id of activations) {
      const entry = watched.get(id)
      if (!entry || !friends.has(id) || entry.poll) continue
      activations.delete(id)
      return begin(id, entry, now)
    }
    while (attempts.length && attempts[0] <= now - windowMs) attempts.shift()
    if (attempts.length >= 5) return
    let best: string | undefined
    let rank = Infinity
    let oldest = Infinity
    for (const [id, e] of watched) {
      if (!friends.has(id) || e.poll) continue
      const last = Math.max(e.receivedAt ?? -Infinity, e.attempted ?? -Infinity, e.requestedAt ?? -Infinity)
      const offline = e.state === 'offline'
      if (offline && now < deferOfflineUntil) continue
      if (!e.priority && now - last < (offline ? 30 : e.silentAt !== undefined ? 5 : 10) * minute) continue
      const score = offline && slot % 5 === 4 ? 1 : e.priority ? 2 : offline ? 4 : 3
      if (score < rank || (score === rank && last < oldest)) {
        best = id
        rank = score
        oldest = last
      }
    }
    if (!best) return
    attempts.push(now)
    history.saveWindow?.(attempts)
    slot++
    return begin(best,watched.get(best)!,now)
  }

  function begin(id:string, entry:Entry, now:number) {
    const poll: Entry['poll'] = {}
    entry.poll = poll
    history.attempted?.(id, now)
    entry.attempted = now
    entry.priority = false
    return { id, complete(success: boolean) {
      if (watched.get(id) !== entry || !friends?.has(id)) return
      if (success) {
        entry.requestedAt = Date.now()
        poll.deadline = entry.requestedAt + 15000
        counts.sent++
      } else {
        counts.sendFailed++
        if (entry.poll === poll) { cancel(entry); entry.priority = true }
      }
    }}
  }

  function getPresence(id: string): Presence {
    return { mutual: friends?.has(id), state: watched.get(id)?.state }
  }

  function getDiagnostics(id: string): PresenceDiagnostics {
    const { requestedAt, receivedAt, reason } = watched.get(id) ?? {}
    return { requestedAt, receivedAt, reason }
  }

  function takeMetrics() {
    const metrics = { watched: watched.size, ...counts }
    counts = counters()
    return metrics
  }

  function forget(id: string) {
    activations.delete(id)
    history.delete(id)
    if (watched.delete(id)) onChange()
  }

  return { activate, watch, setFriends, receive, getPresence, forget, nextRequest, getDiagnostics, takeMetrics }
}
