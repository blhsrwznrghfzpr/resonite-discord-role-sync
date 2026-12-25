import { HubConnectionBuilder, HttpTransportType, LogLevel, type HubConnection } from '@microsoft/signalr'
import { api } from './api.ts'

export function statusHub(headers: Record<string,string>) {
  return new HubConnectionBuilder().withUrl(api + '/hub', {
    headers, skipNegotiation: true, transport: HttpTransportType.WebSockets
  }).configureLogging(LogLevel.None).build()
}

// Wait for the hub completion, not just the WebSocket write. A status event
// may arrive before or after this acknowledgement.
export async function invokeStatus(hub: HubConnection, method: 'RequestStatus' | 'ListenOnContact', id: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      method === 'RequestStatus' ? hub.invoke(method, id, true) : hub.invoke(method, id),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Hub acknowledgement timed out')), 15000)
      })
    ])
    if (result === false) throw Error('Hub request rejected')
  } finally { clearTimeout(timer) }
}
