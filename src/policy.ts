import { z } from 'zod'

export const uid = z.string().regex(/^U-[a-zA-Z0-9_.-]+$/)
export const contactList = z.array(z.object({
  id: uid, contactStatus: z.string(), isAccepted: z.boolean(),
  contactUsername: z.string().nullish(), latestMessageTime: z.string().nullish()
}))
export const contacts = contactList.transform(list => new Set(list.filter(c =>
  c.contactStatus === 'Accepted' && c.isAccepted).map(c => c.id)))

export const notice = z.object({ userId: uid, onlineStatus: z.string() })
export type State = 'online' | 'offline'
export function classify(value: string): State | undefined {
  switch (value.toLowerCase()) {
    case 'online': case 'away': case 'busy': case 'sociable': return 'online'
    case 'invisible': case 'offline': return 'offline'
  }
}

export type Link = { discord: string, res: string, enabled: number }
export type Target = State | 'clear' | 'hold'
export function target(link: Link, friends: Set<string> | undefined,
                       state: State | undefined, expired: boolean): Target {
  if (!link.enabled || (friends && !friends.has(link.res))) return 'clear'
  if (friends && state) return state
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
