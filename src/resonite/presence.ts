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
  reason?: 'expired' | 'unsupported' | 'disconnected' | 'inferredOffline' | 'savedOffline'
}

export const pollInterval = 10 * 60_000
// Allow the next contact refresh and sequential status requests to finish.
const maxAge = pollInterval + 90_000
const notificationWindow = 15_000
type Entry = PresenceDiagnostics & { restoredAt?: number, state?: State, poll?: { inferAt?: number } }

function resetSilence(entry: Entry) {
  entry.poll = undefined
  if (entry.reason === 'inferredOffline') {
    entry.state = undefined
    entry.reason = undefined
  }
}

function counters() {
  return { sent: 0, sendFailed: 0, valid: 0, unsupported: 0, malformed: 0, expired: 0 }
}

export type LastPresence = {
  get(id: string): State | undefined
  set(id: string, state: State): void
  delete(id: string): void
}

export function trackPresence(onChange: () => void, history?: LastPresence) {
  let friends: Set<string> | undefined
  const watched = new Map<string, Entry>()
  let counts = counters()

  function watch(ids: readonly string[]) {
    const allowed = new Set(ids)
    let added = false
    for (const id of allowed) {
      if (!watched.has(id)) {
        watched.set(id, {})
        added = true
      }
    }
    const now = Date.now()
    for (const [id, entry] of watched) {
      if (!allowed.has(id)) {
        forget(id)
        continue
      }
      const previous = entry.state
      const inferred = entry.reason === 'inferredOffline'
      const updated = entry.reason === 'savedOffline' ? entry.restoredAt :
        inferred ? entry.requestedAt : entry.receivedAt
      if (entry.state && updated !== undefined && now - updated > maxAge) {
        entry.state = undefined
        entry.reason = 'expired'
        counts.expired++
      }
      // A logged-out client may not answer. Only an acknowledged, unanswered
      // request can infer offline. Silence between scheduled polls is normal.
      if (entry.poll?.inferAt !== undefined && now >= entry.poll.inferAt) {
        entry.poll = undefined
        if (entry.requestedAt !== undefined && now - entry.requestedAt <= maxAge) {
          entry.state = 'offline'
          entry.reason = 'inferredOffline'
          history?.set(id, 'offline')
        }
      }
      if (previous !== entry.state) onChange()
    }
    return added
  }

  function setFriends(current: Set<string> | undefined) {
    friends = current
    for (const [id, entry] of watched) {
      if (!current) {
        resetSilence(entry)
        entry.state = undefined
        entry.reason = 'disconnected'
      } else if (!current.has(id)) {
        history?.delete(id)
        watched.set(id, {})
      }
    }
    onChange()
  }

  // Restore only after confirming mutual friendship. Never invent a notification time.
  function restoreOffline(id: string) {
    const entry = watched.get(id)
    if (!entry || !friends?.has(id) || entry.state || history?.get(id) !== 'offline') return
    entry.state = 'offline'
    entry.reason = 'savedOffline'
    entry.restoredAt = Date.now()
    onChange()
  }

  function receive(raw: unknown) {
    const event = notice.safeParse(raw)
    if (!event.success) {
      counts.malformed++
      if (raw && typeof raw === 'object' && 'userId' in raw && typeof raw.userId === 'string') {
        const entry = watched.get(raw.userId)
        if (entry) {
          if (entry.reason === 'inferredOffline') history?.delete(raw.userId)
          resetSilence(entry)
          onChange()
        }
      }
      return
    }
    const { userId, onlineStatus } = event.data
    const entry = watched.get(userId)
    if (!entry || !friends?.has(userId)) return
    const previous = entry.state
    resetSilence(entry)
    entry.state = classify(onlineStatus)
    if (entry.state) {
      entry.receivedAt = Date.now()
      entry.reason = undefined
      history?.set(userId, entry.state)
      counts.valid++
    } else {
      history?.delete(userId)
      entry.reason = 'unsupported'
      counts.unsupported++
    }
    if (previous !== entry.state) onChange()
  }

  function getPresence(id: string): Presence {
    return { mutual: friends?.has(id), state: watched.get(id)?.state }
  }

  function getDiagnostics(id: string): PresenceDiagnostics {
    const { requestedAt, receivedAt, reason } = watched.get(id) ?? {}
    return { requestedAt, receivedAt, reason }
  }

  function startRequest(id: string, fullRefresh: boolean) {
    const entry = watched.get(id)
    if (!entry || !friends?.has(id)) return
    if (!fullRefresh && (entry.requestedAt !== undefined || entry.state !== undefined)) return
    // ReceiveStatusUpdate can precede the hub acknowledgement. A notification
    // detaches this poll so a late acknowledgement cannot override it.
    const poll: Entry['poll'] = {}
    entry.poll = poll
    return (success: boolean) => {
      if (watched.get(id) !== entry || !friends?.has(id)) return
      if (success) {
        entry.requestedAt = Date.now()
        poll.inferAt = entry.requestedAt + notificationWindow
        counts.sent++
      } else {
        resetSilence(entry)
        counts.sendFailed++
      }
    }
  }

  function takeMetrics() {
    const metrics = { watched: watched.size, ...counts }
    counts = counters()
    return metrics
  }

  function forget(id: string) {
    const entry = watched.get(id)
    history?.delete(id)
    watched.delete(id)
    if (entry?.state) onChange()
  }

  return { watch, setFriends, restoreOffline, receive, getPresence, forget, isWatched: (id: string) => watched.has(id),
    startRequest, getDiagnostics, takeMetrics }
}
