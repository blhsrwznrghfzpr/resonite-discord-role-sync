import assert from 'node:assert/strict'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { delivery } from '../src/delivery.ts'
import type { Target } from '../src/policy.ts'

const roles = {online:'on',offline:'off'}
test('one changed member, no reads or mass replay after restart, no periodic reapplication', async t => {
  let now = 1000
  t.mock.method(Date,'now',()=>now)
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const links = Array.from({length:1000}, (_,i)=>({discord:String(i),res:'U-'+i,enabled:1}))
  const states = new Map<string,Target>()
  const boot = () => delivery(db,id=>links[Number(id)],l=>states.get(l.discord) ?? 'online',()=>assert.fail())
  const calls: string[] = []
  const send = async (id:string, role:string, add:boolean) => { calls.push(id+(add?'+':'-')+role) }
  let out = boot()
  out.schedule(links)
  while (out.hasWork()) await out.flush(roles,send)
  assert.equal(calls.length,2000)
  calls.length = 0
  out = boot()
  out.schedule(links)
  assert.ok(!out.hasWork())
  states.set('950','offline')
  out.schedule(links)
  await out.flush(roles,send)
  assert.deepEqual(calls.splice(0),['950-on','950+off'])
  now += 60000
  for (let i=0;i<10;i++) {
    out.schedule(links)
    await out.flush(roles,send)
  }
  assert.deepEqual(calls,[])
  now += 86400000
  out = boot()
  out.schedule(links)
  assert.ok(!out.hasWork())
  assert.deepEqual(calls,[])
})

test('withdrawal during a write prevents stale add and survives failed cleanup and restart', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const link = {discord:'1',res:'U-1',enabled:1}
  const boot = () => delivery(db,()=>link,l=>l.enabled?'online':'clear',()=>{})
  let out = boot()
  out.schedule([link])
  await out.flush(roles,async (_id,_role,add)=>{
    assert.ok(!add)
    link.enabled=0
    out.invalidate(link)
  })
  await out.flush(roles,async ()=>{throw Error('fail')})
  out = boot()
  const calls:string[]=[]
  out.schedule([link])
  await out.flush(roles,async (_id,role,add)=>{ assert.ok(!add); calls.push(role) })
  assert.deepEqual(calls,['on','off'])
  out.schedule([link])
  assert.ok(!out.hasWork())
})

test('restoring 1000 cached states without delivery receipts does not replay the whole guild', t => {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const links = Array.from({length:1000}, (_,i)=>({discord:String(i),res:'U-'+i,enabled:1}))
  const out = delivery(db,id=>links[Number(id)],()=> 'offline',()=>assert.fail())
  const calls:string[] = []
  return (async () => {
    for (let i=0;i<3;i++) {
      out.schedule(links,()=>true)
      await out.flush(roles,async id=>{calls.push(id)})
    }
    assert.deepEqual(calls,['0','0'])
  })()
})

test('failed writes never block first delivery of other restored users', async t => {
  let now = 1000
  t.mock.method(Date,'now',()=>now)
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const links = ['a','b','c'].map(discord=>({discord,res:'U-'+discord,enabled:1}))
  const out = delivery(db,id=>links.find(l=>l.discord===id),()=> 'online',()=>{})
  const calls:string[]=[]
  const send = async (id:string) => {
    calls.push(id)
    if (id === 'a') throw Error('write failed')
  }
  out.schedule(links.slice(0,1))
  await out.flush(roles,send)
  now += 2000
  out.schedule(links,()=>true)
  await out.flush(roles,send)
  assert.deepEqual(calls.splice(0),['a','b','b'])
  assert.equal(out.syncedAt.get('b'),now)
  now += 60000
  out.schedule(links,()=>true)
  await out.flush(roles,send)
  assert.deepEqual(calls.splice(0),['a','c','c'])
  now += 60000
  out.schedule(links,()=>true)
  await out.flush(roles,send)
  assert.deepEqual(calls,['a'])
})

test('only members assigned the replaced role are redelivered, even after restart', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const links = ['a','b'].map(discord=>({discord,res:'U-'+discord,enabled:1}))
  const boot = () => delivery(db,id=>links.find(l=>l.discord===id),
    l=>l.discord==='a'?'online':'offline',()=>assert.fail())
  let out = boot()
  out.schedule(links)
  await out.flush(roles,async ()=>{})
  const calls:string[]=[]
  const send = async (id:string,role:string,add:boolean)=>{ calls.push(id+(add?'+':'-')+role) }
  out = boot()
  out.schedule(links)
  const replaced = {online:'replacement',offline:'off'}
  await out.flush(replaced,send)
  assert.deepEqual(calls.splice(0),['a-off','a+replacement'])
  out = boot()
  out.schedule(links)
  await out.flush(replaced,send)
  assert.deepEqual(calls,[])
  await out.flush({...replaced,offline:'new-off'},send)
  assert.deepEqual(calls,['b-replacement','b+new-off'])
})


test('an hour of absent retries cannot starve the 61st member after rejoining', async t => {
  let now = 1000
  t.mock.method(Date,'now',()=>now)
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const links = Array.from({length:61}, (_,i)=>({discord:String(i),res:'U-'+i,enabled:1}))
  const boot = () => delivery(db,id=>links[Number(id)],()=> 'online',()=>assert.fail())
  let out = boot()
  const absent = () => { throw Object.assign(Error('unknown member'),{code:10007}) }
  out.schedule(links)
  await out.flush(roles,async ()=>absent())
  now += 3600000
  for (let minute=0;minute<=60;minute++) {
    if (minute === 30) out = boot()
    const calls:string[] = []
    out.schedule(links)
    await out.flush(roles,async id=>{
      calls.push(id)
      if (id !== '60') absent()
    })
    assert.deepEqual(calls,minute === 60 ? ['60','60'] : [String(minute)])
    out.schedule(links)
    assert.ok(!out.hasWork())
    now += 60000
  }
  assert.ok(out.syncedAt.has('60'))
})
