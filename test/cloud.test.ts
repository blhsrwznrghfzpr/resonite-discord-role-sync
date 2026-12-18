import test from 'node:test'
import assert from 'node:assert/strict'
import { HubConnectionBuilder } from '@microsoft/signalr'
import { pino } from 'pino'
import { cloud } from '../src/cloud.ts'

test('reconnect refreshes only enabled mutual friends, drops stale and unrelated updates', async t => {
  let emit!: (status: unknown) => void
  let disconnect!: () => void
  const calls: unknown[][] = []
  const hub = {
    on(_key: string, fn: typeof emit) { emit = fn },
    onclose(fn: typeof disconnect) { disconnect = fn },
    async start() {}, async stop() {},
    async send(...args: unknown[]) { calls.push(args) }
  }
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis,'fetch', async () => Response.json(['U-a','U-b'].map(id =>
    ({id,contactStatus:'Accepted',isAccepted:true}))))
  const client = cloud('U-test','fake',pino({enabled:false}),()=>{})
  await client.refresh(['U-a','U-c'])
  assert.deepEqual(calls,[['RequestStatus','U-a',true]])
  for (const userId of ['U-a','U-b','U-c']) emit({userId,onlineStatus:'Online'})
  assert.deepEqual([...client.states],[['U-a','online']])
  disconnect()
  assert.equal(client.friends,undefined)
  assert.equal(client.states.size,0)
  await client.refresh(['U-a'])
  assert.equal(calls.length,2)
  emit({userId:'U-a',onlineStatus:'Offline'})
  assert.equal(client.states.get('U-a'),'offline')
  await client.refresh([])
  assert.equal(client.states.size,0)
})
