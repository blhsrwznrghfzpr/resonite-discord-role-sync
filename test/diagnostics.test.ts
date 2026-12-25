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
  assert.deepEqual(p.takeMetrics(),{watched:1, sent:1,sendFailed:0,valid:1,outsidePoll:0,replayed:0,unsupported:1,malformed:1})
})

test('contact initialization keeps just the latest fresh event and requires a watched mutual friend', t => {
  let now = 10
  t.mock.method(Date,'now',()=>now)
  const history = new Map()
  const p = trackPresence(()=>{},history)
  p.watch([id,'U-pending','U-removed','U-stale'])
  p.receive({userId:'U-stale',onlineStatus:'Online'})
  now += 60000
  p.receive({userId:id, onlineStatus:'Offline'})
  now++
  for (const userId of [id,'U-pending','U-removed','U-other']) p.receive({userId,onlineStatus:'Online'})
  p.forget('U-removed')
  assert.equal(history.size,0)
  assert.equal(p.getDiagnostics(id).receivedAt,undefined)
  now += 2000
  p.setFriends(new Set([id,'U-stale','U-removed','U-other']))
  assert.deepEqual([...history],[[id,'online']])
  assert.equal(p.getDiagnostics(id).receivedAt,60011)
  assert.equal(p.takeMetrics().replayed,1)
  p.setFriends(new Set([id,'U-pending']))
  assert.equal(p.getPresence('U-pending').state,undefined)
  assert.equal(p.takeMetrics().replayed,0)
  p.setFriends(undefined)
  p.receive({userId:id,onlineStatus:'Offline'})
  p.setFriends(undefined)
  p.setFriends(new Set([id]))
  assert.equal(p.getPresence(id).state,'online')
})

test('multiple notifications around one poll remain inside its response window across log intervals', t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const p = setup()
  const task = p.nextRequest()!
  p.receive({userId:id,onlineStatus:'Online'})
  assert.equal(p.takeMetrics().outsidePoll,0)
  task.complete(true)
  now = 14999
  p.receive({userId:id,onlineStatus:'Busy'})
  assert.equal(p.takeMetrics().outsidePoll,0)
  now++
  p.receive({userId:id,onlineStatus:'Offline'})
  assert.equal(p.takeMetrics().outsidePoll,1)
  assert.equal(p.getPresence(id).state,'offline')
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

test('fixed elapsed intervals and earliest deadline are independent of local time or roster size', t => {
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const ids = ['U-1','U-2']
  const p = trackPresence(()=>{})
  p.watch(ids)
  p.setFriends(new Set(ids))
  p.receive({userId:ids[0],onlineStatus:'Offline'})
  p.receive({userId:ids[1],onlineStatus:'Online'})
  now = 45*60000-1
  assert.equal(p.nextRequest(),undefined)
  now++
  assert.equal(p.nextRequest()?.id,ids[1])
  p.receive({userId:ids[1],onlineStatus:'Online'})
  now = 60*60000-1
  assert.equal(p.nextRequest(),undefined)
  now++
  assert.equal(p.nextRequest()?.id,ids[0])
  p.receive({userId:ids[0],onlineStatus:'Offline'})
  now = 121*60000
  assert.equal(p.nextRequest()?.id,ids[1])
})

test('failed automatic calls consume 30 seconds while activation and push bypass the persisted interval', t => {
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
  p.nextRequest()!.complete(false)
  p = boot()
  assert.equal(p.nextRequest(),undefined)
  now = 15000
  for (const userId of ids.slice(6)) {
    p.activate(userId)
    const task = p.nextRequest()!
    assert.equal(task.id,userId)
    task.complete(true)
    p.receive({userId,onlineStatus:'Online'})
    assert.equal(p.getPresence(userId).state,'online')
  }
  now = 29999
  assert.equal(p.nextRequest(),undefined)
  now++
  p.nextRequest()!.complete(true)
  assert.equal(p.nextRequest(),undefined)
})
