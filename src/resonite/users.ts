import { z } from 'zod'
import { request } from './api.ts'
import { uid } from './types.ts'

const account = z.object({ id: uid, username: z.string() })

// Query by username directly. Never select a candidate from a partial search.
export async function resolveUsername(name: string): Promise<string | undefined> {
  if (!name || name === '.' || name === '..' || /[\/\\\x00-\x1f\x7f]/.test(name)) return
  const response = await request('/users/' + encodeURIComponent(name) + '?byUsername=true', {}, 10000)
  if (response.status === 404) return
  if (!response.ok) throw Error('Username lookup unavailable')
  const user = account.parse(await response.json())
  if (user.username === name) return user.id
}

export async function fetchUsername(id: string, headers: HeadersInit, timeout = 15000) {
  const response = await request('/users/' + uid.parse(id), { headers }, timeout)
  if (!response.ok) throw Error('User lookup failed')
  return z.object({ username: z.string().min(1) }).parse(await response.json()).username
}
