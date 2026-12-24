import { DatabaseSync } from 'node:sqlite'
import { presenceStore } from '../src/presence-store.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trackPresence } from '../src/resonite/presence.ts'

const id = 'U-1'
function setup() {
  const p = trackPresence(() => {})
  p.watch([id])
  p.setFriends(new Set([id]))
  return p
}

test('notifications persist through silence, invalid updates and disconnection', t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const p = setup()
  const task = p.nextRequest()!
  p.receive({userId:id,onlineStatus:'Online'})
  task.complete(true)
  now += 3600000
  p.watch([id])
  p.receive({userId:id,onlineStatus:'unknown'})
  p.receive({userId:id,onlineStatus:null})
  assert.equal(p.getPresence(id).state,'online')
  p.setFriends(undefined)
  assert.equal(p.getDiagnostics(id).reason,'disconnected')
  p.setFriends(new Set([id]))
  assert.equal(p.getPresence(id).state,'online')
  p.setFriends(new Set())
  assert.equal(p.getPresence(id).state,undefined)
  assert.equal(p.nextRequest(),undefined)
  assert.deepEqual(p.takeMetrics(),{watched:1, sent:1,sendFailed:0,valid:1,unsupported:1,malformed:1})
})

test('push, interruption, failed request or withdrawal cancels pending inference', t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  for (const action of ['push','disconnect','failed','forget','malformed','removed']) {
    const p = setup()
    p.nextRequest()!.complete(true)
    now += 15000
    p.watch([id])
    assert.equal(p.getDiagnostics(id).reason,'silent')
    now += 285000
    const second = p.nextRequest()!
    if (action === 'push') p.receive({userId:id,onlineStatus:'Online'})
    if (action === 'disconnect') p.setFriends(undefined)
    if (action === 'forget') p.forget(id)
    if (action === 'malformed') p.receive({userId:id,onlineStatus:null})
    if (action === 'removed') p.setFriends(new Set())
    second.complete(action !== 'failed')
    now += 16000
    p.watch([id])
    assert.notEqual(p.getPresence(id).state,'offline')
  }
})

test('recovery defers even overdue saved offline users and normal rotation shares capacity', t => {
  let now = 3600000
  t.mock.method(Date,'now',()=>now)
  const ids = Array.from({length:30},(_,i)=>'U-'+i)
  const p = trackPresence(()=>{}, {
    get(key){ return key === 'U-0' ? 'offline' : 'online' },
    set(){}, delete(){}, lastAttempt(){ return 0 }
  })
  p.watch(ids)
  p.setFriends(new Set(ids))
  function poll() {
    const requests:string[]=[]
    for (;;) {
      const task = p.nextRequest()
      if (!task) break
      requests.push(task.id)
      task.complete(true)
      p.receive({userId:task.id,onlineStatus:'Online'})
    }
    return requests
  }
  const startup = poll()
  assert.equal(startup.length,5)
  assert.ok(!startup.includes('U-0'))
  now += 300000
  const normal = poll()
  assert.equal(normal.length,5)
  assert.equal(normal[4],'U-0')
})

test('automatic requests include failures and expire exactly after five minutes', t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const p = trackPresence(()=>{})
  const ids = Array.from({length:10},(_,i)=>'U-'+i)
  p.watch(ids)
  p.setFriends(new Set(ids))
  now = 300000
  p.nextRequest()!.complete(false)
  now += 1000
  for (let i=0;i<4;i++) p.nextRequest()!.complete(true)
  assert.equal(p.nextRequest(),undefined)
  now = 599999
  assert.equal(p.nextRequest(),undefined)
  now++
  p.nextRequest()!.complete(true)
  assert.equal(p.nextRequest(),undefined)
})

test('activations and notifications bypass a full automatic window across restarts', t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const ids = Array.from({length:14},(_,i)=>'U-'+i)
  function boot() {
    const tracker = trackPresence(()=>{},presenceStore(db))
    tracker.watch(ids)
    tracker.setFriends(new Set(ids))
    return tracker
  }
  let p = boot()
  for (let i=0;i<5;i++) p.nextRequest()!.complete(true)
  p = boot()
  assert.equal(p.nextRequest(),undefined)
  for (const userId of ids.slice(6)) {
    p.activate(userId)
    const task = p.nextRequest()!
    assert.equal(task.id,userId)
    task.complete(true)
    p.receive({userId,onlineStatus:'Online'})
    assert.equal(p.getPresence(userId).state,'online')
  }
  now = 299999
  assert.equal(p.nextRequest(),undefined)
  now++
  for (let i=0;i<5;i++) p.nextRequest()!.complete(true)
  assert.equal(p.nextRequest(),undefined)
})
