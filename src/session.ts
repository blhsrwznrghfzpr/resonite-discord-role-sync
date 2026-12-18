import type { Logger } from 'pino'

// PATCH extends the existing session in place. Do not create password sessions on boot.
export function sessionKeeper(user: string, token: string, log: Logger) {
  let running = false
  let next = 0
  let failures = 0
  return async function renew() {
    if (running || Date.now() < next) return
    running = true
    try {
      const response = await fetch('https://api.resonite.com/userSessions', {
        method: 'PATCH', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: 'res ' + user + ':' + token }
      })
      if (response.status === 401 || response.status === 403) {
        next = Date.now() + 3600000
        log.error('Resonite session rejected. Run login.ts again and restart bot.')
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
