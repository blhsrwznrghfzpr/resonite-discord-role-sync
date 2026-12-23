import { DatabaseSync } from 'node:sqlite'
import { presenceStore } from '../src/presence-store.ts'
import { registrations } from '../src/registration.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { HubConnectionBuilder } from '@microsoft/signalr'
import { pino } from 'pino'
import { createResoniteClient, createSession } from '../src/resonite/index.ts'
import { changes, target } from '../src/policy.ts'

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

test('reconnect polls enabled mutual friends immediately and ignores unrelated updates', async t => {
  let emit!: (status: unknown) => void
  let disconnect!: () => void
  const calls: unknown[][] = []
  const hub = {
    on(_key: string, fn: typeof emit) { emit = fn },
    onclose(fn: typeof disconnect) { disconnect = fn },
    async start() {}, async stop() {},
    async invoke(...args: unknown[]) { calls.push(args) }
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
  assert.deepEqual(client.getPresence('U-a'),{mutual:true,state:'offline'})
  assert.equal(calls.length,2)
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
  now += 600000
  await client.refresh(['U-a'])
  assert.deepEqual(client.getPresence('U-a'),{mutual:false,state:undefined})
})

test('ten-minute sweeps, immediate push updates and no extra requests for existing members', async t => {
  let now = 0
  let reads = 0
  let dirty = false
  let emit!: (status: unknown) => void
  const calls: string[] = []
  const hub = {
    on(_key: string, fn: typeof emit) { emit = fn },
    onclose() {}, async start() {}, async stop() {},
    async invoke(method: string, id: string) {
      assert.equal(method, 'RequestStatus')
      calls.push(id)
      // The hub can deliver the event before the invocation completes.
      emit({userId:id, onlineStatus:'Online'})
    }
  }
  t.mock.method(Date, 'now', () => now)
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (init.method === 'PATCH') return new Response(null, {status:204})
    reads++
    return Response.json(['U-a','U-b'].map(id => ({id, contactStatus:'Accepted', isAccepted:true})))
  })
  const client = createResoniteClient({...options, onChange() { dirty = true }})
  t.after(() => client.stop())
  const ids = ['U-a']
  await client.refresh(ids)
  for (now = 2000; now < 600000; now += 2000) {
    if (now === 300000) ids.push('U-b')
    await client.refresh(ids)
    if (now === 200000) {
      dirty = false
      emit({userId:'U-a', onlineStatus:'Away'})
      assert.equal(client.getDiagnostics('U-a').receivedAt, now)
      assert.equal(dirty, false)
    }
    if (now === 240000) {
      dirty = false
      emit({userId:'U-a',onlineStatus:'Offline'})
      assert.ok(dirty)
    }
    if (now === 540000) emit({userId:'U-a',onlineStatus:'Busy'})
    assert.equal(client.getPresence('U-a').state, now >= 240000 && now < 540000 ? 'offline' : 'online')
    if (now < 300000) {
      assert.equal(reads, 1)
      assert.equal(calls.length, 1)
    }
  }
  assert.equal(reads, 2)
  assert.deepEqual(calls, ['U-a','U-b'])
  await client.refresh(ids)
  assert.equal(reads, 3)
  assert.deepEqual(calls, ['U-a','U-b','U-a','U-b'])
  now += 599999
  await client.refresh(ids)
  assert.equal(client.getPresence('U-a').state, 'online')
  assert.equal(reads, 3)
  now++
  await client.refresh(ids)
  assert.equal(reads, 4)
  assert.deepEqual(calls, ['U-a','U-b','U-a','U-b','U-a','U-b'])
})

test('a silent successful poll triggers an offline role change, then login replaces it', async t => {
  let now = 0
  let dirty = false
  let emit!: (status: unknown) => void
  const link = {discord:'1', res:'U-a', enabled:1}
  const hub = {
    on(_key: string, fn: typeof emit) { emit = fn },
    onclose() {}, async start() {}, async stop() {},
    async invoke() { return null }
  }
  t.mock.method(Date, 'now', () => now)
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis,'fetch', async (_url: string, init: RequestInit) =>
    init.method === 'PATCH' ? new Response(null, {status:204}) :
      Response.json([{id:link.res,contactStatus:'Accepted',isAccepted:true}]))
  const client = createResoniteClient({...options, onChange() { dirty = true }})
  t.after(() => client.stop())
  const goal = () => target(link, client.getPresence(link.res), false)
  await client.refresh([link.res])
  assert.equal(goal(), 'hold')
  dirty = false
  now += 16000
  await client.refresh([link.res])
  assert.ok(dirty)
  assert.deepEqual(changes(goal(), new Set(), 'on', 'off'), [{id:'off',add:true}])
  emit({userId:link.res,onlineStatus:'Online'})
  assert.deepEqual(changes(goal(), new Set(['off']), 'on', 'off'), [{id:'off',add:false},{id:'on',add:true}])
})

test('a missing hub acknowledgement times out and cannot turn a failed poll into offline', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:100000})
  let signalStart!: () => void
  const started = new Promise<void>(resolve => { signalStart = resolve })
  const hub = {
    on() {}, onclose() {}, async start() {}, async stop() {},
    invoke() { signalStart(); return new Promise(() => {}) }
  }
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis,'fetch', async (_url: string, init: RequestInit) =>
    init.method === 'PATCH' ? new Response(null, {status:204}) :
      Response.json([{id:'U-a',contactStatus:'Accepted',isAccepted:true}]))
  const client = createResoniteClient(options)
  t.after(() => client.stop())
  const poll = client.refresh(['U-a'])
  await started
  t.mock.timers.tick(15000)
  await poll
  assert.equal(client.getDiagnostics('U-a').requestedAt, undefined)
  assert.equal(client.getDiagnostics('U-a').reason, 'disconnected')
  assert.equal(client.takeMetrics().sendFailed, 1)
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
    async invoke() { calls.push('invoke') }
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

test('restart and reconnect defer offline users, while re-enable polls only the resumed account', async t => {
  const db = new DatabaseSync(':memory:')
  let now = 0
  let emit!: (status: unknown) => void
  let disconnect!: () => void
  const calls: string[] = []
  const hub = {
    on(_key: string, fn: typeof emit) { emit = fn },
    onclose(fn: typeof disconnect) { disconnect = fn },
    async start() {}, async stop() {},
    async invoke(_method: string, id: string) { calls.push(id) }
  }
  const ids = ['U-a','U-b','U-c']
  t.mock.method(Date, 'now', () => now)
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) =>
    init.method === 'PATCH' ? new Response(null, {status:204}) :
      Response.json(ids.map(id => ({id,contactStatus:'Accepted',isAccepted:true}))))
  const boot = () => createResoniteClient({...options, history:presenceStore(db)})
  let client = boot()
  t.after(async () => { await client.stop(); db.close() })
  const links = registrations(db, client.requestFriend, previous => {
    if (previous) client.forget(previous.res)
  })
  const tick = () => client.refresh(links.all().filter(l => l.enabled).map(l => l.res))
  await tick()
  for (const id of ids) await links.enable(id,id)
  await tick()
  assert.deepEqual(calls.splice(0), ids)
  emit({userId:'U-a',onlineStatus:'Busy'})
  emit({userId:'U-b',onlineStatus:'Invisible'})
  now += 16000
  await tick() // U-c inferred offline
  await client.stop()
  client = boot()
  const restarted = registrations(db, client.requestFriend, previous => {
    if (previous) client.forget(previous.res)
  })
  await tick()
  assert.deepEqual(calls.splice(0), ['U-a'])
  assert.equal(client.getPresence('U-a').state, undefined)
  for (const id of ids.slice(1)) {
    assert.equal(client.getPresence(id).state, 'offline')
    assert.equal(client.getDiagnostics(id).requestedAt, undefined)
    assert.equal(client.getDiagnostics(id).receivedAt, undefined)
  }
  emit({userId:'U-a',onlineStatus:'Online'})
  now += 350000
  disconnect()
  await tick()
  assert.deepEqual(calls.splice(0), ['U-a'])
  restarted.disable('U-b')
  await restarted.enable('U-b')
  await tick()
  assert.deepEqual(calls.splice(0), ['U-b'])
  emit({userId:'U-b',onlineStatus:'Offline'})
  emit({userId:'U-c',onlineStatus:'Online'})
  assert.equal(client.getPresence('U-c').state, 'online')
  client.interrupt()
  await tick()
  assert.deepEqual(calls.splice(0), ['U-a','U-c'])
  now += 250000
  await tick()
  assert.deepEqual(calls, ids)
})

test('a due sweep includes saved offline friends on reconnect and loop recovery', async t => {
  let now = 100000
  let disconnect!: () => void
  const calls: string[] = []
  const ids = ['U-a', 'U-b']
  const hub = {
    on() {}, onclose(fn: typeof disconnect) { disconnect = fn },
    async start() {}, async stop() {},
    async invoke(method: string, id: string) {
      assert.equal(method, 'RequestStatus')
      calls.push(id)
    }
  }
  t.mock.method(Date, 'now', () => now)
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) =>
    init.method === 'PATCH' ? new Response(null, {status:204}) :
      Response.json(ids.map(id => ({id,contactStatus:'Accepted',isAccepted:true}))))
  const history = new Map<string, 'online' | 'offline'>([['U-a','online'], ['U-b','offline']])
  const client = createResoniteClient({...options, history})
  t.after(() => client.stop())
  await client.refresh(ids)
  assert.deepEqual(calls.splice(0), ['U-a'])
  now += 599999
  disconnect()
  await client.refresh(ids)
  assert.deepEqual(calls.splice(0), ['U-a'])
  now++
  disconnect()
  await client.refresh(ids)
  assert.deepEqual(calls.splice(0), ids)
  await client.refresh(ids)
  assert.deepEqual(calls, [])
  now += 600001
  client.interrupt()
  await client.refresh(ids)
  assert.deepEqual(calls, ids)
})

test('an interrupted sweep retries saved offline friends on the next connection', async t => {
  let now = 0
  let disconnect!: () => void
  const ids = ['U-a', 'U-b']
  const calls: string[] = []
  const hub = {
    on() {}, onclose(fn: typeof disconnect) { disconnect = fn },
    async start() {}, async stop() {},
    async invoke(method: string, id: string) {
      assert.equal(method, 'RequestStatus')
      calls.push(id)
      if (now === 600000 && id === 'U-a') throw Error('request failed')
      if (now === 1206000 && id === 'U-b') disconnect()
    }
  }
  t.mock.method(Date, 'now', () => now)
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) =>
    init.method === 'PATCH' ? new Response(null, {status:204}) :
      Response.json(ids.map(id => ({id,contactStatus:'Accepted',isAccepted:true}))))
  const history = new Map<string, 'online' | 'offline'>([['U-a','online'], ['U-b','offline']])
  const client = createResoniteClient({...options, history})
  t.after(() => client.stop())
  async function check(time: number, expected: string[]) {
    now = time
    await client.refresh(ids)
    assert.deepEqual(calls.splice(0), expected, 'refresh at ' + time)
  }
  await check(0, ['U-a'])
  await check(600000, ['U-a']) // First request aborts the sweep before U-b.
  await check(604000, []) // Retry backoff
  await check(606000, ids)
  await check(608000, [])
  await check(1206000, ids) // Lost connection during the last invocation
  await check(1208000, ids)
  await check(1210000, [])
})
