import { z } from 'zod'
import { contactList, uid } from './policy.ts'

type Send = (payload: Record<string, unknown>) => Promise<unknown>
export function friendRequests(owner: string, headers: Record<string, string>, send: Send) {
  const inFlight = new Set<string>()
  const recent = new Map<string, number>()
  async function read(path: string) {
    const response = await fetch('https://api.resonite.com/users/' + path, {
      headers, redirect: 'error', signal: AbortSignal.timeout(15000)
    })
    if (!response.ok) throw Error('Contact lookup failed')
    return response.json()
  }
  return async function request(id: string, dry: boolean, active: () => boolean) {
    if (!uid.safeParse(id).success || owner === id) return 'blocked'
    if (inFlight.has(id)) return 'busy'
    inFlight.add(id)
    try {
      const list = contactList.parse(await read(owner + '/contacts'))
      const entry = list.find(c => c.id === id)
      if (entry?.contactStatus === 'Accepted') return entry.isAccepted ? 'mutual' : 'pending'
      if (entry && !['None', 'Requested'].includes(entry.contactStatus)) return 'blocked'
      if (dry) return 'preview'
      if ((recent.get(id) ?? 0) > Date.now()) return 'cooldown'
      const username = entry?.contactUsername || z.object({username:z.string().min(1)}).parse(await read(id)).username
      if (!active()) return 'cancelled'
      // Avoid immediately repeating an operation whose response may have been lost.
      recent.set(id, Date.now() + 60000)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const ok = await Promise.race([
          send({ ownerId:owner, id, contactUsername:username, contactStatus:'Accepted',
            isAccepted:entry?.isAccepted ?? false, userStatus:{}, profile:{},
            latestMessageTime:entry?.latestMessageTime ?? '1970-01-01T00:00:00Z' }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('Contact timeout')), 15000)
          })
        ])
        if (ok !== true) return 'unknown'
        return entry?.contactStatus === 'Requested' ? 'accepted' : 'sent'
      } finally { clearTimeout(timer) }
    } catch { return 'unknown' }
    finally { inFlight.delete(id) }
  }
}
