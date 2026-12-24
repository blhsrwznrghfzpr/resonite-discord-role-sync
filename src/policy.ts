import type { Presence, State } from './resonite/index.ts'

export type Link = { discord: string, res: string, enabled: number }
export type Target = State | 'clear' | 'hold'
export function target(link: Link, { mutual, state }: Presence): Target {
  if (!link.enabled || mutual === false) return 'clear'
  return mutual && state ? state : 'hold'
}

export function changes(goal: Target, online: string, offline: string) {
  if (goal === 'hold') return []
  if (goal === 'clear') return [{id:online,add:false},{id:offline,add:false}]
  const on = goal === 'online'
  return [{id:on ? offline : online,add:false},{id:on ? online : offline,add:true}]
}
