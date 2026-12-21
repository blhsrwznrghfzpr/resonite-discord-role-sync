import { notice, type Presence, type State } from './types.ts'

export function classify(value: string): State | undefined {
  switch (value.toLowerCase()) {
    case 'online': case 'away': case 'busy': case 'sociable': return 'online'
    case 'invisible': case 'offline': return 'offline'
  }
}

export function trackPresence(onChange: () => void) {
  let friends: Set<string> | undefined
  let watched = new Set<string>()
  const states = new Map<string, { state: State, seen: number }>()

  function watch(ids: readonly string[]) {
    const added = ids.some(id => !watched.has(id))
    watched = new Set(ids)
    const now = Date.now()
    for (const [id, entry] of states) {
      if (!watched.has(id) || now - entry.seen > 180000) {
        states.delete(id)
        onChange()
      }
    }
    return added
  }

  function setFriends(current: Set<string> | undefined) {
    friends = current
    for (const id of states.keys()) if (!friends?.has(id)) states.delete(id)
    onChange()
  }

  function receive(raw: unknown) {
    const event = notice.safeParse(raw)
    if (!event.success) return
    const { userId, onlineStatus } = event.data
    if (!watched.has(userId) || !friends?.has(userId)) return
    const state = classify(onlineStatus)
    if (state) states.set(userId, { state, seen: Date.now() })
    else states.delete(userId)
    onChange()
  }

  function getPresence(id: string): Presence {
    return { mutual: friends?.has(id), state: states.get(id)?.state }
  }

  function forget(id: string) {
    watched.delete(id)
    if (states.delete(id)) onChange()
  }

  return { watch, setFriends, receive, getPresence, forget, isWatched: (id: string) => watched.has(id) }
}
