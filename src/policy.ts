import type { Presence, State } from './resonite/index.ts'

export type Link = { discord: string, res: string, enabled: number }
export type Target = State | 'clear' | 'hold'
export function target(link: Link, { mutual, state }: Presence, expired: boolean): Target {
  if (!link.enabled || mutual === false) return 'clear'
  if (mutual && state) return state
  return expired ? 'clear' : 'hold'
}

export function changes(goal: Target, roles: Set<string>, online: string, offline: string) {
  if (goal === 'hold') return []
  const want = goal === 'online' ? online : goal === 'offline' ? offline : null
  const remove = [online, offline].filter(id => id !== want && roles.has(id))
    .map(id => ({ id, add: false }))
  if (want && !roles.has(want)) remove.push({ id: want, add: true })
  return remove
}
