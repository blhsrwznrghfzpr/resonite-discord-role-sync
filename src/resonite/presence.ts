import type { Metrics, Queue } from '../metrics.ts'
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
  inferred?: boolean
  reason?: 'unsupported' | 'disconnected' | 'inferredOffline' | 'saved' | 'silent'
}

export type LastPresence = {
  get(id: string): State | undefined
  set(id: string, state: State, receivedAt?:number, inferred?:boolean): void
  diagnostics?(id:string): Pick<PresenceDiagnostics, 'receivedAt' | 'inferred'>
  delete(id: string): void
  lastAutomatic?(): number | undefined
  markAutomatic?(at:number): void
  lastAttempt?(id:string): number | undefined
  attempted?(id:string, at:number): void
}

type Poll = { deadline?: number, automatic:boolean, answeredAt?:number }
type Entry = PresenceDiagnostics & {
  state?: State
  poll?: Poll
  responseWindow?: Poll
  buffered?: { state: State, at: number }
  eligibleSince?: number
  silentAt?: number
  priority?: boolean
  attempted?: number
  // A restored timestamp is for display only. It cannot postpone a recovery poll.
  savedReceivedAt?: number
}

function cancel(entry: Entry) {
  entry.poll = undefined
  entry.silentAt = undefined
}

function counters() {
  return { sent:0, sendFailed:0, valid:0, outsidePoll:0, replayed:0, unsupported:0, malformed:0 }
}

export function trackPresence(onChange: () => void, history: LastPresence = new Map(), metrics?: Metrics) {
  let friends: Set<string> | undefined
  const watched = new Map<string, Entry>()
  let counts = counters()
  const minute = 60000
  const minimumSpacing = 30000
  const intervals = {online:45 * minute, offline:60 * minute, unknown:5 * minute}
  let lastAutomatic = history.lastAutomatic?.() ?? -Infinity
  let deferOfflineUntil = 0

  // Contact reads, subscriptions and automatic status requests share one slot.
  function reserveAutomatic() {
    const now = Date.now()
    if (now - lastAutomatic < minimumSpacing) return false
    history.markAutomatic?.(now)
    lastAutomatic = now
    return true
  }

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
      const saved = history.diagnostics?.(id)
      watched.set(id, {state, attempted, savedReceivedAt:saved?.receivedAt, inferred:saved?.inferred,
        reason:state ? 'saved' : undefined, priority:state !== 'offline'})
      added = true
    }
    const now = Date.now()
    for (const [id, entry] of watched) {
      if (!allowed.has(id)) { forget(id); continue }
      if (entry.poll?.deadline === undefined || now < entry.poll.deadline) continue
      const deadline = entry.poll.deadline
      entry.poll = undefined
      if (now - entry.requestedAt! > minute) { cancel(entry); continue }
      metrics?.count('unanswered',deadline)
      if (entry.state === 'offline') continue
      if (entry.silentAt === undefined) {
        entry.silentAt = entry.requestedAt
        entry.reason = 'silent'
      } else if (entry.requestedAt! - entry.silentAt >= 5 * minute) {
        entry.state = 'offline'
        entry.reason = 'inferredOffline'
        entry.silentAt = undefined
        entry.inferred = true
        history.set(id, 'offline', entry.receivedAt ?? entry.savedReceivedAt, true)
        metrics?.count('inferred')
        onChange()
      }
    }
    metrics?.observe(queue(now))
    return added
  }

  function setFriends(current: Set<string> | undefined) {
    const recovery = !friends && current
    if (recovery) deferOfflineUntil = Date.now() + 5 * minute
    friends = current
    const now = Date.now()
    for (const [id, entry] of watched) {
      if (!current || !current.has(id)) entry.eligibleSince = undefined
      else entry.eligibleSince ??= now
      if (!current) {
        cancel(entry)
        entry.buffered = undefined
        entry.responseWindow = undefined
        entry.reason = 'disconnected'
      } else if (!current.has(id)) {
        history.delete(id)
        watched.set(id, {priority:true})
      } else if (recovery) {
        entry.priority = entry.state !== 'offline'
        if (entry.reason === 'disconnected') entry.reason = entry.state ? 'saved' : undefined
        const buffered = entry.buffered
        entry.buffered = undefined
        if (buffered && now - buffered.at < minute) {
          counts.replayed++
          apply(id, entry, buffered.state, buffered.at)
        }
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
    if (!entry || (friends && !friends.has(userId))) return
    const state = classify(onlineStatus)
    if (!state) {
      cancel(entry)
      entry.reason = 'unsupported'
      counts.unsupported++
      return
    }
    if (!friends) {
      // Keep only the latest normalized state until mutual consent is known.
      entry.buffered = {state, at:Date.now()}
      return
    }
    apply(userId, entry, state, Date.now())
  }

  function apply(userId:string, entry:Entry, state:State, at:number) {
    // An accepted notification cancels inference immediately. Keep the window
    // for attribution because one request can produce multiple notifications.
    const poll = entry.responseWindow
    const responding = poll && (poll.deadline === undefined || at < poll.deadline)
    // Count each valid event, but at most one answer per successful request.
    if (responding && poll.answeredAt === undefined) {
      poll.answeredAt = at
      if (poll.deadline !== undefined) metrics?.count('answered',at)
    } else if (entry.poll?.deadline !== undefined && at >= entry.poll.deadline && at - entry.requestedAt! <= minute) {
      // A late event can beat the next scheduler tick.
      metrics?.count('unanswered',entry.poll.deadline)
    }
    cancel(entry)
    activations.delete(userId)
    counts.valid++
    metrics?.count(responding ? 'duringPoll' : 'outsidePoll',at)
    if (!responding) counts.outsidePoll++
    entry.receivedAt = at
    entry.reason = undefined
    entry.priority = false
    entry.inferred = false
    history.set(userId, state, at)
    if (state === entry.state) return
    if (entry.state !== undefined) {
      if (!responding) metrics?.count('push',at)
      else if (poll?.automatic) metrics?.count('correction',at)
    }
    entry.state = state
    onChange()
  }

  function deadline(id:string, e:Entry, now:number) {
    if (!friends?.has(id) || e.poll || activations.has(id)) return
    if (e.state === 'offline' && now < deferOfflineUntil) return
    const last = Math.max(e.receivedAt ?? -Infinity, e.attempted ?? -Infinity, e.requestedAt ?? -Infinity)
    const interval = e.silentAt !== undefined ? intervals.unknown : intervals[e.state ?? 'unknown']
    return e.priority ? last : last + interval
  }

  function queue(now = Date.now()):Queue {
    let waiting = 0, longest = 0
    for (const [id,e] of watched) {
      const due = deadline(id,e,now)
      if (due === undefined || now < due) continue
      const since = Math.max(due, e.eligibleSince ?? now, e.state === 'offline' ? deferOfflineUntil : -Infinity)
      waiting++
      longest = Math.max(longest,Math.floor((now-since)/1000))
    }
    return {waiting,longest}
  }

  // Explicit activation bypasses the automatic interval once.
  function nextRequest(deferRoutine = false) {
    const now = Date.now()
    if (!friends) return
    for (const id of activations) {
      const entry = watched.get(id)
      if (!entry || !friends.has(id) || entry.poll) continue
      activations.delete(id)
      return begin(id, entry, now, false)
    }
    if (now - lastAutomatic < minimumSpacing) return
    let best: string | undefined
    let rank = Infinity
    let earliest = Infinity
    for (const [id, e] of watched) {
      const due = deadline(id,e,now)
      if (due === undefined || now < due) continue
      // Confirm a possible logout first, then serve the most overdue user.
      const score = e.silentAt !== undefined ? 0 : 1
      if (score < rank || (score === rank && due < earliest)) {
        best = id
        rank = score
        earliest = due
      }
    }
    if (!best || (deferRoutine && rank !== 0) || !reserveAutomatic()) return
    return begin(best,watched.get(best)!,now,true)
  }

  function begin(id:string, entry:Entry, now:number, automatic:boolean) {
    const poll: Entry['poll'] = {automatic}
    entry.poll = poll
    entry.responseWindow = poll
    history.attempted?.(id, now)
    metrics?.count(automatic ? 'auto' : 'manual')
    entry.attempted = now
    entry.priority = false
    return { id, automatic, complete(success: boolean) {
      if (watched.get(id) !== entry || !friends?.has(id)) return
      if (success) {
        entry.requestedAt = Date.now()
        poll.deadline = entry.requestedAt + 15000
        if (poll.answeredAt !== undefined) metrics?.count('answered',poll.answeredAt)
        counts.sent++
      } else {
        counts.sendFailed++
        if (entry.responseWindow === poll) entry.responseWindow = undefined
        if (entry.poll === poll) { cancel(entry); entry.priority = true }
      }
    }}
  }

  function getPresence(id: string): Presence {
    return { mutual: friends?.has(id), state: watched.get(id)?.state }
  }

  function getDiagnostics(id: string): PresenceDiagnostics {
    const { requestedAt, receivedAt, savedReceivedAt, inferred, reason } = watched.get(id) ?? {}
    return { requestedAt, receivedAt:receivedAt ?? savedReceivedAt, inferred, reason }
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

  return { queue, reserveAutomatic, activate, watch, setFriends, receive, getPresence, forget, nextRequest, getDiagnostics, takeMetrics }
}
