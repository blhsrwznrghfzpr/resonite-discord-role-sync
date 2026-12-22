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
  reason?: 'expired' | 'unsupported' | 'disconnected' | 'inferredOffline'
}

type Entry = PresenceDiagnostics & { state?: State, silentSince?: number }
const maxRequestGap = 90000

function resetSilence(entry: Entry) {
  entry.silentSince = undefined
  if (entry.reason === 'inferredOffline') {
    entry.state = undefined
    entry.reason = undefined
  }
}

function counters() {
  return { sent: 0, sendFailed: 0, valid: 0, unsupported: 0, malformed: 0, expired: 0 }
}

export function trackPresence(onChange: () => void) {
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
      const { requestedAt, receivedAt } = entry
      if (requestedAt === undefined || now - requestedAt > maxRequestGap) resetSilence(entry)
      if (entry.state && entry.reason !== 'inferredOffline' && receivedAt !== undefined && now - receivedAt > 180000) {
        entry.state = undefined
        entry.reason = 'expired'
        counts.expired++
      }
      // Logged-out clients may never send an Offline event. Require two acknowledged
      // polls in separate cycles and give the asynchronous notification time to arrive.
      if (!entry.state && entry.silentSince !== undefined && requestedAt !== undefined &&
          requestedAt - entry.silentSince >= 45000 && now - requestedAt >= 15000) {
        entry.state = 'offline'
        entry.reason = 'inferredOffline'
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
      } else if (!current.has(id)) watched.set(id, {})
    }
    onChange()
  }

  function receive(raw: unknown) {
    const event = notice.safeParse(raw)
    if (!event.success) {
      counts.malformed++
      if (raw && typeof raw === 'object' && 'userId' in raw && typeof raw.userId === 'string') {
        const entry = watched.get(raw.userId)
        if (entry) {
          resetSilence(entry)
          onChange()
        }
      }
      return
    }
    const { userId, onlineStatus } = event.data
    const entry = watched.get(userId)
    if (!entry || !friends?.has(userId)) return
    resetSilence(entry)
    entry.state = classify(onlineStatus)
    if (entry.state) {
      entry.receivedAt = Date.now()
      entry.reason = undefined
      counts.valid++
    } else {
      entry.reason = 'unsupported'
      counts.unsupported++
    }
    onChange()
  }

  function getPresence(id: string): Presence {
    return { mutual: friends?.has(id), state: watched.get(id)?.state }
  }

  function getDiagnostics(id: string): PresenceDiagnostics {
    const { requestedAt, receivedAt, reason } = watched.get(id) ?? {}
    return { requestedAt, receivedAt, reason }
  }

  function requested(id: string, success: boolean) {
    const entry = watched.get(id)
    if (!entry || !friends?.has(id)) return
    if (success) {
      const now = Date.now()
      if (entry.requestedAt !== undefined && now - entry.requestedAt > maxRequestGap) resetSilence(entry)
      entry.silentSince ??= now
      entry.requestedAt = now
      counts.sent++
    } else {
      resetSilence(entry)
      counts.sendFailed++
    }
  }

  function takeMetrics() {
    const metrics = { watched: watched.size, ...counts }
    counts = counters()
    return metrics
  }

  function forget(id: string) {
    const entry = watched.get(id)
    watched.delete(id)
    if (entry?.state) onChange()
  }

  return { watch, setFriends, receive, getPresence, forget, isWatched: (id: string) => watched.has(id),
    requested, getDiagnostics, takeMetrics }
}
