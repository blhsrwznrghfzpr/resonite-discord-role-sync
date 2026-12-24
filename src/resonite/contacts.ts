import { request } from './api.ts'
import { fetchUsername } from './users.ts'
import { contactList, uid, type Contact, type Logger, type RequestFriend } from './types.ts'

export async function fetchContacts(owner: string, headers: HeadersInit, log?: Logger) {
  const response = await request('/users/' + uid.parse(owner) + '/contacts', { headers })
  if (!response.ok) {
    log?.warn('Contacts unavailable (HTTP ' + response.status + '). Check session token.')
    throw Error('Contact lookup failed')
  }
  return contactList.parse(await response.json())
}

export function mutualFriends(list: Contact[]) {
  return new Set(list.filter(c => c.contactStatus === 'Accepted' && c.isAccepted).map(c => c.id))
}

type Send = (payload: Record<string, unknown>) => Promise<unknown>
type ContactRequest = (id:string, active:()=>boolean, onRead?:(contacts:Contact[])=>void) => ReturnType<RequestFriend>
export function friendRequests(owner: string, headers: HeadersInit, send: Send,
  read = () => fetchContacts(owner, headers)): ContactRequest {
  const inFlight = new Set<string>()
  const recent = new Map<string, number>()
  return async (id, active, onRead) => {
    if (!uid.safeParse(id).success || owner === id) return 'blocked'
    if (inFlight.has(id)) return 'busy'
    inFlight.add(id)
    try {
      const list = await read()
      onRead?.(list)
      const entry = list.find(c => c.id === id)
      if (entry?.contactStatus === 'Accepted') return entry.isAccepted ? 'mutual' : 'pending'
      if (entry && !['None', 'Requested'].includes(entry.contactStatus)) return 'blocked'
      if ((recent.get(id) ?? 0) > Date.now()) return 'cooldown'
      const username = entry?.contactUsername || await fetchUsername(id, headers)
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
