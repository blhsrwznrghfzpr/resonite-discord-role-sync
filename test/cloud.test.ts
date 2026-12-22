import test from 'node:test'
import assert from 'node:assert/strict'
import { HubConnectionBuilder } from '@microsoft/signalr'
import { pino } from 'pino'
import { createResoniteClient, createSession } from '../src/resonite/index.ts'

const options = { userId: 'U-test', token: 'fake', log: pino({ enabled: false }), onChange() {} }

test('interactive login verifies account and sends TOTP only when supplied', async t => {
  const requests: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init))
    return Response.json({ entity: { userId: 'U-test', token: 'fake' } })
  })
  const login = { userId: 'U-test', username: 'Alice', password: 'sample', secretMachineId: 'machine' }
  assert.equal(await createSession({ ...login, totp: '123456' }), 'fake')
  await assert.rejects(createSession({ ...login, userId: 'U-other' }), /Unexpected session user/)
  assert.equal(requests[0].url, 'https://api.resonite.com/userSessions')
  assert.equal(requests[0].method, 'POST')
  assert.equal(requests[0].redirect, 'error')
  assert.equal(requests[0].headers.get('TOTP'), '123456')
  assert.equal(requests[1].headers.has('TOTP'), false)
  assert.match(requests[0].headers.get('UID')!, /^[0-9a-f]{64}$/)
  assert.deepEqual(await requests[0].json(), {
    username: 'Alice', authentication: { $type: 'password', password: 'sample' },
    secretMachineId: 'machine', rememberMe: true
  })
})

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
  let now = 100000
  t.mock.method(Date, 'now', () => now)
  let friends = ['U-a','U-b']
  t.mock.method(globalThis,'fetch', async (_url: string, init: RequestInit) =>
    init.method === 'PATCH' ? new Response(null, {status:204}) :
      Response.json(friends.map(id => ({id,contactUsername:'Alice',contactStatus:'Accepted',isAccepted:true}))))
  const client = createResoniteClient(options)
  t.after(() => client.stop())
  await client.refresh(['U-a','U-c'])
  assert.equal(client.contactName('U-a'), 'Alice')
  assert.equal(client.contactName('U-b'), undefined)
  assert.deepEqual(calls,[['RequestStatus','U-a',true]])
  assert.equal(client.getDiagnostics('U-a').requestedAt, now)
  assert.equal(client.getDiagnostics('U-c').requestedAt, undefined)
  assert.equal(client.takeMetrics().sent, 1)
  for (const userId of ['U-a','U-b','U-c']) emit({userId,onlineStatus:'Online'})
  assert.deepEqual(client.getPresence('U-a'),{mutual:true,state:'online'})
  assert.deepEqual(client.getPresence('U-b'),{mutual:true,state:undefined})
  assert.deepEqual(client.getPresence('U-c'),{mutual:false,state:undefined})
  disconnect()
  assert.deepEqual(client.getPresence('U-a'),{mutual:undefined,state:undefined})
  assert.equal(client.getDiagnostics('U-a').reason, 'disconnected')
  await client.refresh(['U-a'])
  assert.equal(calls.length,2)
  emit({userId:'U-a',onlineStatus:'Offline'})
  assert.equal(client.getPresence('U-a').state,'offline')
  now += 180001
  await client.refresh(['U-a'])
  assert.deepEqual(client.getPresence('U-a'),{mutual:true,state:undefined})
  emit({userId:'U-a',onlineStatus:'Online'})
  client.forget('U-a')
  emit({userId:'U-a',onlineStatus:'Online'})
  assert.equal(client.getDiagnostics('U-a').receivedAt, undefined)
  assert.equal(client.getPresence('U-a').state,undefined)
  await client.refresh(['U-a'])
  emit({userId:'U-a',onlineStatus:'Online'})
  await client.refresh([])
  assert.equal(client.getPresence('U-a').state,undefined)
  await client.refresh(['U-a'])
  emit({userId:'U-a',onlineStatus:'Online'})
  friends = []
  now += 60000
  await client.refresh(['U-a'])
  assert.deepEqual(client.getPresence('U-a'),{mutual:false,state:undefined})
})

test('friend request checks consent and refreshes contacts on the next tick', async t => {
  const updates: unknown[][] = []
  let reads = 0
  const hub = {
    on() {}, onclose() {}, async start() {}, async stop() {},
    async invoke(...args: unknown[]) { updates.push(args); return true }
  }
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'PATCH') return new Response(null, {status:204})
    assert.equal(url, 'https://api.resonite.com/users/U-test/contacts')
    assert.equal(new Headers(init.headers).get('authorization'), 'res U-test:fake')
    reads++
    return Response.json([{id:'U-a', contactUsername:'Alice', contactStatus:'Requested', isAccepted:true}])
  })
  const client = createResoniteClient(options)
  t.after(() => client.stop())
  assert.equal(await client.requestFriend('U-a', () => true), 'unknown')
  await client.refresh(['U-a'])
  await client.refresh(['U-a'])
  assert.equal(reads, 1)
  assert.equal(await client.requestFriend('U-a', () => false), 'cancelled')
  assert.equal(updates.length, 0)
  await client.refresh(['U-a'])
  assert.equal(await client.requestFriend('U-a', () => true), 'accepted')
  assert.equal(updates.length, 1)
  assert.equal(updates[0][0], 'UpdateContact')
  const before = reads
  await client.refresh(['U-a'])
  assert.equal(reads, before + 1)
})

test('stop cancels renewal and discards a late contacts response', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 100000 })
  let finish!: (response: Response) => void
  const contacts = new Promise<Response>(resolve => { finish = resolve })
  const calls: string[] = []
  const hub = {
    on() {}, onclose() {}, async start() {}, async stop() { calls.push('stop') },
    async send() { calls.push('send') }
  }
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(init.method ?? 'GET')
    return init.method === 'PATCH' ? new Response(null, {status:204}) : contacts
  })
  const client = createResoniteClient(options)
  const pending = client.refresh(['U-a'])
  await Promise.resolve()
  assert.deepEqual(calls, ['PATCH', 'GET'])
  await client.stop()
  finish(Response.json([{id:'U-a',contactStatus:'Accepted',isAccepted:true}]))
  await pending
  await client.refresh(['U-a'])
  assert.equal(await client.requestFriend('U-a', () => true), 'unknown')
  t.mock.timers.tick(43200000)
  assert.deepEqual(calls, ['PATCH', 'GET', 'stop'])
  assert.deepEqual(client.getPresence('U-a'), {mutual:undefined,state:undefined})
})
