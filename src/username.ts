import { z } from 'zod'
import { uid } from './policy.ts'

const account = z.object({ id: uid, username: z.string() })

// Query by username directly. Never select a candidate from a partial search.
export async function resolveUsername(name: string): Promise<string | undefined> {
  if (!name || name === '.' || name === '..' || /[\/\\\x00-\x1f\x7f]/.test(name)) return
  const url = 'https://api.resonite.com/users/' + encodeURIComponent(name) + '?byUsername=true'
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) })
  if (response.status === 404) return
  if (!response.ok) throw Error('Username lookup unavailable')
  const user = account.parse(await response.json())
  if (user.username === name) return user.id
}
