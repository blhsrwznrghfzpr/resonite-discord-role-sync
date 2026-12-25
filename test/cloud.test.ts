import { dailyMetrics } from '../src/metrics.ts'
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
  assert.equal(client.connectionState(),'disconnected')
  await client.refresh(['U-a','U-c'])
  assert.equal(client.connectionState(),'connected')
  assert.deepEqual(calls,[])
  now += 30000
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
  assert.equal(client.connectionState(),'disconnected')
  assert.deepEqual(client.getPresence('U-a'),{mutual:undefined,state:'online'})
  assert.equal(client.getDiagnostics('U-a').reason, 'disconnected')
  now += 30000
  await client.refresh(['U-a'])
  now += 30000
  await client.refresh(['U-a'])
  assert.deepEqual(calls.slice(1), [['RequestStatus','U-a',true], ['ListenOnContact','U-a']])
  emit({userId:'U-a',onlineStatus:'Offline'})
  assert.equal(client.getPresence('U-a').state,'offline')
  now += 180001
  await client.refresh(['U-a'])
  assert.deepEqual(client.getPresence('U-a'),{mutual:true,state:'offline'})
  assert.equal(calls.length,3)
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
  now += 1800000
  await client.refresh(['U-a'])
  assert.deepEqual(client.getPresence('U-a'),{mutual:true,state:'online'})
})

test('a second silent successful poll triggers an offline role change, then login replaces it', async t => {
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
  const goal = () => target(link, client.getPresence(link.res))
  await client.refresh([link.res])
  now += 30000
  await client.refresh([link.res])
  assert.equal(goal(), 'hold')
  dirty = false
  now += 16000
  await client.refresh([link.res])
  assert.equal(goal(),'hold')
  now += 300000
  await client.refresh([link.res])
  now += 16000
  await client.refresh([link.res])
  assert.ok(dirty)
  assert.equal(goal(),'offline')
  emit({userId:link.res,onlineStatus:'Online'})
  assert.deepEqual(changes(goal(), 'on', 'off'), [{id:'off',add:false},{id:'on',add:true}])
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
  await client.refresh(['U-a'])
  t.mock.timers.tick(30000)
  const poll = client.refresh(['U-a'])
  await started
  t.mock.timers.tick(15000)
  await poll
  assert.equal(client.getDiagnostics('U-a').requestedAt, undefined)
  assert.equal(client.getDiagnostics('U-a').reason, 'disconnected')
  assert.equal(client.takeMetrics().sendFailed, 1)
})

test('friend request checks consent and uses cached contacts until the scheduled check', async t => {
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
  assert.equal(await client.requestFriend('U-a', () => true), 'pending')
  assert.equal(reads, before)
  assert.equal(updates.length,1)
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
    async invoke(method: string, id: string) {
      if (method === 'RequestStatus') calls.push(id)
      else assert.equal(method, 'ListenOnContact')
    }
  }
  const ids = ['U-a','U-b','U-c']
  t.mock.method(Date, 'now', () => now)
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) =>
    init.method === 'PATCH' ? new Response(null, {status:204}) :
      Response.json(ids.map(id => ({id,contactStatus:'Accepted',isAccepted:true}))))
  const metrics = dailyMetrics(db,()=>assert.fail())
  const boot = () => createResoniteClient({...options, history:presenceStore(db),metrics})
  let client = boot()
  t.after(async () => { await client.stop(); db.close() })
  const links = registrations(db, client.requestFriend, (previous, activated) => {
    if (previous) client.forget(previous.res)
    if (activated) client.activate(activated)
  })
  const tick = () => client.refresh(links.all().filter(l => l.enabled).map(l => l.res))
  await tick()
  for (const id of ids) await links.enable(id,id)
  await tick()
  assert.deepEqual(calls.splice(0), ids)
  emit({userId:'U-a',onlineStatus:'Busy'})
  emit({userId:'U-b',onlineStatus:'Invisible'})
  now += 16000
  await tick()
  now = 300000
  await tick()
  assert.deepEqual(calls.splice(0), ['U-c'])
  now += 16000
  await tick() // U-c inferred offline
  await client.stop()
  client = boot()
  const restarted = registrations(db, client.requestFriend, (previous, activated) => {
    if (previous) client.forget(previous.res)
    if (activated) client.activate(activated)
  })
  await tick()
  assert.deepEqual(calls,[])
  now += 30000
  await tick()
  now += 30000
  await tick()
  assert.deepEqual(calls.splice(0), ['U-a'])
  assert.equal(client.getPresence('U-a').state, 'online')
  for (const id of ids.slice(1)) {
    assert.equal(client.getPresence(id).state, 'offline')
    assert.equal(client.getDiagnostics(id).requestedAt, undefined)
    assert.equal(client.getDiagnostics(id).receivedAt, id === 'U-b' ? 0 : undefined)
    assert.equal(client.getDiagnostics(id).inferred, id === 'U-c')
  }
  emit({userId:'U-a',onlineStatus:'Online'})
  now += 350000
  disconnect()
  await tick()
  now += 30000
  await tick()
  assert.deepEqual(calls.splice(0), ['U-a'])
  assert.match(metrics.summary(client.queue(),now),/再接続 1回/)
  restarted.disable('U-b')
  await restarted.enable('U-b')
  await tick()
  assert.deepEqual(calls.splice(0), ['U-b'])
  emit({userId:'U-b',onlineStatus:'Offline'})
  emit({userId:'U-c',onlineStatus:'Online'})
  assert.equal(client.getPresence('U-c').state, 'online')
  client.interrupt()
  await tick()
  for (let i=0;i<3;i++) {
    now += 30000
    await tick()
  }
  assert.deepEqual(calls.splice(0).sort(), ['U-a','U-c'])
  now += 250000
  await tick()
  // Recovery uses the first slot for U-a, so its silent retry is due now.
  assert.deepEqual(calls, ['U-a'])
})


test('1000 friends share the contact and status interval across reconnects', async t => {
  let now = 0, reads = 0
  let disconnect!: () => void
  let emit!: (event: unknown) => void
  const ids = Array.from({length:1000}, (_,i) => 'U-' + i)
  const calls: string[] = []
  const hub = {
    on(_key:string, cb:typeof emit) { emit = cb },
    onclose(fn: typeof disconnect) { disconnect = fn },
    async start() {}, async stop() {},
    async invoke(method:string, id:string) {
      calls.push(method)
      if (method === 'RequestStatus') emit({userId:id, onlineStatus:'Online'})
    }
  }
  t.mock.method(Date, 'now', () => now)
  t.mock.method(HubConnectionBuilder.prototype, 'build', () => hub)
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit) => {
    if (init.method === 'PATCH') return new Response(null,{status:204})
    assert.ok(url.endsWith('/contacts'))
    reads++
    return Response.json(ids.map(id => ({id,contactStatus:'Accepted',isAccepted:true,contactUsername:'Member'})))
  })
  const client = createResoniteClient(options)
  t.after(() => client.stop())
  await client.refresh(ids)
  assert.equal(calls.length,0)
  assert.equal(await client.getUsername(ids[0]),'Member')
  assert.equal(reads,1)
  now = 30000
  await client.refresh(ids)
  assert.equal(calls.length,1)
  disconnect()
  now = 59999
  await client.refresh(ids)
  assert.equal(reads,1)
  now++
  await client.refresh(ids)
  assert.equal(reads,1)
  assert.equal(calls.length,2)
  now = 90000
  await client.refresh(ids)
  assert.deepEqual(calls,['RequestStatus','RequestStatus','ListenOnContact'])
  emit({userId:ids[500], onlineStatus:'Offline'})
  assert.equal(client.getPresence(ids[500]).state,'offline')
  now = 1860000
  await client.refresh(ids)
  assert.equal(reads,1)
  assert.deepEqual(calls,['RequestStatus','RequestStatus','ListenOnContact','RequestStatus'])
  assert.equal(client.takeMetrics().listenOk,1)
})

test('100 members use identical automatic spacing across day and night, including contacts', async t => {
  let now = 0
  const ids = Array.from({length:100},(_,i)=>'U-'+i)
  const contacts = ids.map(id=>({id,contactStatus:'Accepted',isAccepted:true}))
  const sent:number[]=[]
  const subscriptions = new Set<string>()
  let emit!: (event:unknown)=>void
  const reply = (userId:string) => emit({userId, onlineStatus:ids.indexOf(userId)<30?'Online':'Offline'})
  const first = new Map<string,number>()
  const hub = {
    on(_key:string, cb:typeof emit) { emit=cb },
    onclose(){}, async start(){}, async stop(){},
    async invoke(method:string,id:string) {
      sent.push(now)
      if (method === 'ListenOnContact') {
        assert.ok(!subscriptions.has(id))
        subscriptions.add(id)
        return
      }
      assert.equal(method,'RequestStatus')
      if (!first.has(id)) first.set(id,now)
      reply(id)
    }
  }
  t.mock.method(Date,'now',()=>now)
  t.mock.method(HubConnectionBuilder.prototype,'build',()=>hub)
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>{
    if (init.method==='PATCH') return new Response(null,{status:204})
    sent.push(now)
    return Response.json(contacts)
  })
  const hour = 3600000
  async function simulate(start:number) {
    now = start
    sent.length = 0
    first.clear()
    subscriptions.clear()
    const client = createResoniteClient(options)
    t.after(()=>client.stop())
    await client.refresh(ids)
    ids.forEach(reply)
    for (now=start+2000;now<start+2*hour;now+=2000) await client.refresh(ids)
    assert.equal(first.size,100)
    assert.equal(subscriptions.size,100)
    assert.equal(client.takeMetrics().listenFailed,0)
    assert.ok(first.get(ids[0])! >= start+45*60000)
    assert.ok(first.get(ids[30])! >= start+hour)
    assert.ok(sent.every((at,i)=>!i || at-sent[i-1]>=30000))
    return sent.map(at=>at-start)
  }
  const day = await simulate(0)
  const night = await simulate(12*hour)
  assert.deepEqual(night,day)
})

test('early pushes survive startup and subscriptions follow connections without a status poll', async t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  let emit!: (status:unknown)=>void, disconnect!: ()=>void
  const id = 'U-a'
  const calls:unknown[][] = []
  let starts = 0
  const hub = {
    on(key:string, fn:typeof emit) { assert.equal(key,'ReceiveStatusUpdate'); emit = fn },
    onclose(fn:typeof disconnect) { disconnect = fn },
    async start() { if (++starts === 1) emit({userId:id,onlineStatus:'Online'}) },
    async stop() {},
    async invoke(...args:unknown[]) { calls.push(args) }
  }
  t.mock.method(HubConnectionBuilder.prototype,'build',()=>hub)
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>
    init.method === 'PATCH' ? new Response(null,{status:204}) :
      Response.json([{id,contactStatus:'Accepted',isAccepted:true}]))
  const history = new Map([[id,'offline' as const]])
  const client = createResoniteClient({...options,history})
  t.after(()=>client.stop())
  await client.refresh([id])
  assert.equal(client.getPresence(id).state,'online')
  assert.equal(client.takeMetrics().replayed,1)
  for (now of [30000,60000]) await client.refresh([id])
  assert.deepEqual(calls,[['ListenOnContact',id]])
  emit({userId:id,onlineStatus:'Offline'})
  assert.equal(history.get(id),'offline')
  disconnect()
  emit({userId:id,onlineStatus:'Online'})
  await client.refresh([id])
  assert.equal(client.getPresence(id).state,'offline')
  assert.deepEqual(calls,[['ListenOnContact',id],['ListenOnContact',id]])
  emit({userId:id,onlineStatus:'Busy'})
  assert.equal(history.get(id),'online')
  assert.equal(client.getDiagnostics(id).requestedAt,undefined)
  const stats = client.takeMetrics()
  assert.equal(stats.listenOk,2)
  assert.equal(stats.outsidePoll,2)
  client.forget(id)
  emit({userId:id,onlineStatus:'Offline'})
  assert.equal(history.has(id),false)
})

test('a subscription timeout preserves an incoming event and does not start offline inference', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000})
  const id = 'U-a'
  let emit!: (status:unknown)=>void
  const calls:string[] = []
  const hub = {
    on(_key:string,fn:typeof emit) { emit = fn },
    onclose() {}, async start() {}, async stop() {},
    invoke(method:string) {
      calls.push(method)
      return new Promise(()=>{})
    }
  }
  t.mock.method(HubConnectionBuilder.prototype,'build',()=>hub)
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>
    init.method === 'PATCH' ? new Response(null,{status:204}) :
      Response.json([{id,contactStatus:'Accepted',isAccepted:true}]))
  const client = createResoniteClient({...options,history:new Map([[id,'offline']])})
  t.after(()=>client.stop())
  await client.refresh([id])
  t.mock.timers.tick(30000)
  const pending = client.refresh([id])
  emit({userId:id,onlineStatus:'Online'})
  t.mock.timers.tick(15000)
  await pending
  await client.refresh([id])
  assert.deepEqual(calls,['ListenOnContact'])
  assert.deepEqual(client.getPresence(id),{mutual:true,state:'online'})
  assert.equal(client.getDiagnostics(id).reason,undefined)
  assert.equal(client.takeMetrics().listenFailed,1)
})

test('a rejected contact subscription backs off without disconnecting or starving other members', async t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const ids = ['U-a','U-b','U-pending']
  const calls:string[][] = []
  const hub = {
    on() {}, onclose() {}, async start() {}, async stop() {},
    async invoke(method:string,id:string) {
      calls.push([method,id])
      return method !== 'ListenOnContact' || id !== 'U-a'
    }
  }
  t.mock.method(HubConnectionBuilder.prototype,'build',()=>hub)
  t.mock.method(globalThis,'fetch',async (_url:string,init:RequestInit)=>
    init.method === 'PATCH' ? new Response(null,{status:204}) :
      Response.json(['U-a','U-b','U-other'].map(id=>({id,contactStatus:'Accepted',isAccepted:true}))))
  const history = new Map(ids.map(id=>[id,'offline' as const]))
  const client = createResoniteClient({...options,history})
  t.after(()=>client.stop())
  for (now of [0,29999,30000,59999,60000,90000,329999]) await client.refresh(ids)
  assert.deepEqual(calls,[['ListenOnContact','U-a'],['ListenOnContact','U-b']])
  assert.equal(client.getPresence('U-a').mutual,true)
  assert.equal(client.getDiagnostics('U-a').requestedAt,undefined)
  const stats = client.takeMetrics()
  assert.equal(stats.listenOk,1)
  assert.equal(stats.listenFailed,1)
  assert.equal(stats.sendFailed,0)
  assert.deepEqual(client.subscriptionStatus(),{total:2,active:1,failed:1})
  now++
  await client.refresh(ids)
  assert.deepEqual(calls.at(-1),['ListenOnContact','U-a'])
  now = 3600000
  await client.refresh(ids.slice(0,2))
  assert.deepEqual(calls.at(-1),['RequestStatus','U-a'])
})

test('only enabled non-mutual members keep a shared 30-minute contact check alive', async t => {
  let now = 0, reads = 0, sends = 0
  let accepted = false
  const interval = 30*60000
  const hub = {
    on() {}, onclose() {}, async start() {}, async stop() {},
    async invoke(method:string) {
      if (method === 'UpdateContact') sends++
      return true
    }
  }
  t.mock.method(Date,'now',()=>now)
  t.mock.method(HubConnectionBuilder.prototype,'build',()=>hub)
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if (init.method === 'PATCH') return new Response(null,{status:204})
    if (!url.endsWith('/contacts')) return Response.json({username:'Alice'})
    reads++
    return Response.json(accepted ? [{id:'U-a',contactStatus:'Accepted',isAccepted:true}] : [])
  })
  const client = createResoniteClient(options)
  t.after(()=>client.stop())
  await client.refresh([])
  now += 3*interval
  await client.refresh([])
  assert.equal(await client.requestFriend('U-a',()=>true),'sent')
  await client.refresh(['U-a','U-b'])
  now += interval-1
  client.interrupt()
  await client.refresh(['U-a','U-b'])
  assert.equal(await client.requestFriend('U-a',()=>true),'pending')
  assert.equal(sends,1)
  assert.equal(reads,1)
  now++
  await client.refresh(['U-a','U-b'])
  assert.equal(reads,2)
  accepted = true
  now += interval
  await client.refresh(['U-a','U-b'])
  assert.equal(reads,3)
  assert.equal(client.getPresence('U-a').mutual,true)
  now += interval
  await client.refresh(['U-a'])
  now += interval
  await client.refresh(['U-a'])
  assert.equal(reads,3)
})
