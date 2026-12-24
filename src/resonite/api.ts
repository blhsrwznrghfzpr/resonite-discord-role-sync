import type { Metrics } from '../metrics.ts'

let counter: Metrics['count'] | undefined
export function observeRequests(count: Metrics['count']) {
  counter = count
}

export const api = 'https://api.resonite.com'

export function authorization(userId: string, token: string) {
  return { Authorization: 'res ' + userId + ':' + token }
}

export function request(path: string, options: RequestInit, timeout = 15000) {
  counter?.(path.endsWith('/contacts') ? 'contacts' : 'other')
  return fetch(api + path, { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) })
}
