import test from 'node:test'
import assert from 'node:assert/strict'
import { trackPresence } from '../src/resonite/presence.ts'
import { target } from '../src/policy.ts'
import { statusText } from '../src/status.ts'

const link = { discord: '1', res: 'U-private', enabled: 1 }
const id = link.res
function setup() {
  const tracker = trackPresence(() => {})
  tracker.watch([id])
  tracker.setFriends(new Set([id]))
  return tracker
}

test('a successful send does not refresh the last known state or reset stale diagnostics', t => {
  let now = 1000000
  t.mock.method(Date, 'now', () => now)
  const tracker = setup()
  tracker.receive({userId:id, onlineStatus:'Online'})
  now += 180000
  tracker.watch([id])
  assert.equal(tracker.getPresence(id).state, 'online')
  now += 1
  tracker.watch([id])
  const expiry = now + 300000
  tracker.requested(id, true)
  const info = tracker.getDiagnostics(id)
  assert.deepEqual(info, {requestedAt: now, receivedAt: 1000000, reason:'expired'})
  assert.equal(target(link, tracker.getPresence(id), now >= expiry), 'hold')
  const hold = statusText('hold', info, expiry)
  assert.match(hold, /3分以上/)
  assert.match(hold, /<t:1480:T>/)
  assert.match(hold, /<t:1000:T>/)
  assert.match(hold, /<t:1180:T>/)
  now = expiry
  tracker.watch([id])
  const goal = target(link, tracker.getPresence(id), now >= expiry)
  assert.equal(goal, 'clear')
  assert.match(statusText(goal, tracker.getDiagnostics(id)), /5分以上/)
  assert.equal(tracker.takeMetrics().expired, 1)
  tracker.receive({userId:id, onlineStatus:'Offline'})
  assert.equal(tracker.getDiagnostics(id).reason, undefined)
  assert.equal(tracker.getDiagnostics(id).receivedAt, now)
  assert.equal(target(link, tracker.getPresence(id), true), 'offline')
})

test('two silent polls infer offline after a response window, never fabricate a receipt, and recover on login', t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const tracker = setup()
  tracker.requested(id, true)
  now = 60000
  tracker.watch([id])
  assert.equal(tracker.getPresence(id).state, undefined)
  tracker.requested(id, true)
  now += 14999
  tracker.watch([id])
  assert.equal(tracker.getPresence(id).state, undefined)
  now++
  tracker.watch([id])
  assert.equal(target(link, tracker.getPresence(id), true), 'offline')
  const info = tracker.getDiagnostics(id)
  assert.equal(info.receivedAt, undefined)
  assert.match(statusText('offline', info), /推定/)
  assert.equal(tracker.takeMetrics().valid, 0)
  for (let i = 0; i < 10; i++) {
    now += 60000
    tracker.watch([id])
    tracker.requested(id, true)
    assert.equal(tracker.getPresence(id).state, 'offline')
  }
  tracker.receive({userId:id, onlineStatus:'Online'})
  assert.equal(tracker.getPresence(id).state, 'online')
  assert.equal(tracker.getDiagnostics(id).reason, undefined)
})

test('healthy silent polling after logout replaces expired online presence and preserves offline', t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  for (const status of ['Online', 'Offline']) {
    const tracker = setup()
    tracker.receive({userId:id, onlineStatus:status})
    for (let i = 0; i < 3; i++) {
      now += 60000
      tracker.watch([id])
      assert.equal(tracker.getPresence(id).state, status.toLowerCase())
      tracker.requested(id, true)
    }
    now += 16000
    tracker.watch([id])
    assert.equal(tracker.getPresence(id).state, 'offline')
    assert.equal(tracker.getDiagnostics(id).reason, 'inferredOffline')
    assert.equal(tracker.takeMetrics().expired, 1)
    tracker.setFriends(new Set())
    assert.equal(target(link, tracker.getPresence(id), false), 'clear')
    assert.equal(tracker.getDiagnostics(id).reason, undefined)
  }
})

test('interruptions and unrecognized events break a run of silent polls', t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  for (const interruption of ['disconnect','failed','gap','unsupported','malformed','forget']) {
    const tracker = setup()
    tracker.requested(id, true)
    now += 60000
    tracker.requested(id, true)
    now += 16000
    tracker.watch([id])
    assert.equal(tracker.getPresence(id).state, 'offline')
    switch (interruption) {
      case 'disconnect': tracker.setFriends(undefined); break
      case 'failed': tracker.requested(id, false); break
      case 'gap': now += 90000; break
      case 'unsupported': tracker.receive({userId:id, onlineStatus:'unknown'}); break
      case 'malformed': tracker.receive({userId:id, onlineStatus:null}); break
      case 'forget': tracker.watch([]); break
    }
    tracker.watch([id])
    assert.equal(tracker.getPresence(id).state, undefined, interruption)
    tracker.setFriends(new Set([id]))
    tracker.requested(id, true)
    now += 60000
    tracker.watch([id])
    assert.equal(tracker.getPresence(id).state, undefined, interruption)
  }
})

test('diagnostics count only expected fields and do not expose payloads or identifiers', () => {
  const tracker = setup()
  tracker.requested(id, true)
  tracker.requested(id, false)
  tracker.receive({userId:id, onlineStatus:'Away', sessions:['private']})
  const last = tracker.getDiagnostics(id).receivedAt
  tracker.receive({userId:'U-other', onlineStatus:'Online'})
  tracker.receive({userId:id, onlineStatus:42})
  tracker.receive({userId:id, onlineStatus:'private unknown status'})
  assert.equal(tracker.getDiagnostics(id).receivedAt, last)
  assert.equal(tracker.getPresence(id).state, undefined)
  const text = statusText('hold', tracker.getDiagnostics(id))
  assert.match(text, /判定できない/)
  assert.doesNotMatch(text, /private/)
  assert.deepEqual(tracker.takeMetrics(),
    {watched:1, sent:1, sendFailed:1, valid:1, unsupported:1, malformed:1, expired:0})
  assert.deepEqual(tracker.takeMetrics(),
    {watched:1, sent:0, sendFailed:0, valid:0, unsupported:0, malformed:0, expired:0})
})

test('disconnect preserves the timestamp for diagnosis, removal erases it', () => {
  const tracker = setup()
  assert.match(statusText('hold', tracker.getDiagnostics(id)), /未受信/)
  tracker.requested(id, true)
  tracker.receive({userId:id, onlineStatus:'Busy'})
  tracker.setFriends(undefined)
  assert.match(statusText('hold', tracker.getDiagnostics(id)), /途切れ/)
  assert.ok(tracker.getDiagnostics(id).receivedAt)
  tracker.setFriends(new Set())
  assert.equal(tracker.getDiagnostics(id).receivedAt, undefined)
  assert.equal(tracker.getDiagnostics(id).requestedAt, undefined)
  tracker.setFriends(new Set([id]))
  tracker.receive({userId:id, onlineStatus:'Busy'})
  tracker.watch([])
  assert.equal(tracker.getDiagnostics(id).receivedAt, undefined)
})
