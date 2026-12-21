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
  reason?: 'expired' | 'unsupported' | 'disconnected'
}

function counters() {
  return { sent: 0, sendFailed: 0, valid: 0, unsupported: 0, malformed: 0, expired: 0 }
}

export function trackPresence(onChange: () => void) {
  let friends: Set<string> | undefined
  const watched = new Map<string, PresenceDiagnostics & { state?: State }>()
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
      if (!allowed.has(id)) forget(id)
      else if (entry.state && entry.receivedAt !== undefined && now - entry.receivedAt > 180000) {
        entry.state = undefined
        entry.reason = 'expired'
        counts.expired++
        onChange()
      }
    }
    return added
  }

  function setFriends(current: Set<string> | undefined) {
    friends = current
    for (const [id, entry] of watched) {
      if (!current) {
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
      return
    }
    const { userId, onlineStatus } = event.data
    const entry = watched.get(userId)
    if (!entry || !friends?.has(userId)) return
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
    if (!entry) return
    if (success) {
      entry.requestedAt = Date.now()
      counts.sent++
    } else counts.sendFailed++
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
