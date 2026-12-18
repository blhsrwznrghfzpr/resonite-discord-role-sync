import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pino } from 'pino'
import { sessionKeeper } from '../src/session.ts'
import { friendRequests } from '../src/request.ts'

const log = pino({ enabled:false })
const active = () => true
test('extend once at boot, retry transient errors and avoid password login', async t => {
  let now = 100000
  t.mock.method(Date, 'now', () => now)
  const calls: Request[] = []
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit) => {
    calls.push(new Request(url,init))
    return new Response(null,{status:calls.length === 1 ? 503 : 204})
  })
  const renew = sessionKeeper('U-bot','sample',log)
  await Promise.all([renew(),renew()])
  assert.equal(calls.length,1)
  now += 60000
  await renew()
  await renew()
  assert.equal(calls.length,2)
  now += 43200000
  await renew()
  assert.equal(calls.length,3)
  for (const r of calls) {
    assert.equal(r.url,'https://api.resonite.com/userSessions')
    assert.equal(r.method,'PATCH')
    assert.equal(r.headers.get('authorization'),'res U-bot:sample')
    assert.equal(r.body,null)
  }
})
test('rejected sessions back off', async t => {
  let calls = 0
  t.mock.method(globalThis,'fetch',async () => { calls++; return new Response(null,{status:401}) })
  const renew = sessionKeeper('U-bot','sample',log)
  await renew()
  await renew()
  assert.equal(calls,1)
})
test('new request sends only once, verifies ID and respects dry run and cancellation',async t => {
  const sent: Record<string,unknown>[] = []
  t.mock.method(globalThis,'fetch',async (url:string) => Response.json(url.endsWith('/contacts') ? [] : {username:'Alice'}))
  const request = friendRequests('U-bot',{},async data => {sent.push(data); return true})
  assert.equal(await request('U-bot',false,active),'blocked')
  assert.equal(await request('U-alice',true,active),'preview')
  assert.equal(await request('U-alice',false,()=>false),'cancelled')
  assert.deepEqual(await Promise.all([request('U-alice',false,active),request('U-alice',false,active)]),['sent','busy'])
  assert.equal(await request('U-alice',false,active),'cooldown')
  assert.equal(sent.length,1)
  assert.equal(sent[0].id,'U-alice')
  assert.equal(sent[0].ownerId,'U-bot')
  assert.equal(sent[0].contactStatus,'Accepted')
})
test('existing relationships and incoming requests', async t => {
  let calls = 0
  let contactStatus = 'Accepted'
  let isAccepted = false
  t.mock.method(globalThis,'fetch',async () => Response.json([{id:'U-a',contactStatus,isAccepted,contactUsername:'Alice'}]))
  const request = friendRequests('U-bot',{},async () => { calls++; return true })
  assert.equal(await request('U-a',false,active),'pending')
  isAccepted = true
  assert.equal(await request('U-a',false,active),'mutual')
  for (contactStatus of ['Blocked','Ignored','Unknown']) assert.equal(await request('U-a',false,active),'blocked')
  contactStatus = 'Requested'
  assert.equal(await request('U-a',false,active),'accepted')
  assert.equal(calls,1)
})
test('failed lookup or rejected update never reports success', async t => {
  let unavailable = true
  t.mock.method(globalThis,'fetch',async () => unavailable ? new Response(null,{status:500}) :
    Response.json([{id:'U-a',contactStatus:'Requested',isAccepted:true,contactUsername:'Alice'}]))
  const request = friendRequests('U-bot',{},async () => false)
  assert.equal(await request('U-a',false,active),'unknown')
  unavailable = false
  assert.equal(await request('U-a',false,active),'unknown')
})
