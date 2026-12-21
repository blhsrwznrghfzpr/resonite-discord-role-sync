import { z } from 'zod'

export const uid = z.string().regex(/^U-[a-zA-Z0-9_.-]+$/)
export const contactList = z.array(z.object({
  id: uid, contactStatus: z.string(), isAccepted: z.boolean(),
  contactUsername: z.string().nullish(), latestMessageTime: z.string().nullish()
}))
export type Contact = z.infer<typeof contactList>[number]
export const notice = z.object({ userId: uid, onlineStatus: z.string() })

export type State = 'online' | 'offline'
export type Presence = { mutual: boolean | undefined, state: State | undefined }
export type FriendResult = 'sent' | 'accepted' | 'pending' | 'mutual' | 'blocked'
  | 'busy' | 'cooldown' | 'cancelled' | 'unknown'
export type RequestFriend = (id: string, active: () => boolean) => Promise<FriendResult>

export type Logger = {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}
