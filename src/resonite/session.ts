import { createHash } from 'node:crypto'
import { z } from 'zod'
import { authorization, request } from './api.ts'
import { uid, type Logger } from './types.ts'

type Login = {
  userId: string
  username: string
  password: string
  secretMachineId: string
  totp?: string
}

export async function createSession({ userId, username, password, secretMachineId, totp }: Login) {
  uid.parse(userId)
  const response = await request('/userSessions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      UID: createHash('sha256').update(secretMachineId).digest('hex'),
      ...(totp ? { TOTP: totp } : {})
    },
    body: JSON.stringify({ username, authentication: { $type: 'password', password }, secretMachineId, rememberMe: true })
  }, 20000)
  if (!response.ok) throw Error('Login failed')
  const { entity } = z.object({ entity: z.object({ userId: uid, token: z.string().min(1) }) }).parse(await response.json())
  if (entity.userId !== userId) throw Error('Unexpected session user')
  return entity.token
}

// PATCH extends the existing session in place. Do not create password sessions on boot.
export function sessionKeeper(user: string, token: string, log: Logger) {
  let running = false
  let next = 0
  let failures = 0
  return async function renew() {
    if (running || Date.now() < next) return
    running = true
    try {
      const response = await request('/userSessions', { method: 'PATCH', headers: authorization(user, token) })
      if (response.status === 401 || response.status === 403) {
        next = Date.now() + 3600000
        log.error('Resonite session rejected. A new login is required.')
        return
      }
      if (!response.ok) {
        const retry = response.headers.get('retry-after')
        if (response.status === 429 && retry) {
          const until = /^\d+$/.test(retry) ? Date.now() + Number(retry)*1000 : Date.parse(retry)
          if (Number.isFinite(until)) next = until
        }
        throw Error('renewal failed')
      }
      failures = 0
      next = Date.now() + 12 * 3600000
      log.info('Resonite session extended')
    } catch {
      next = Math.max(next, Date.now() + Math.min(3600000, 60000 * 2 ** failures++))
      log.warn('Session extension failed; retry scheduled')
    } finally { running = false }
  }
}
