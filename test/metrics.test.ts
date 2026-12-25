import { presenceStore } from '../src/presence-store.ts'
import { statusText } from '../src/status.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dailyMetrics } from '../src/metrics.ts'
import { trackPresence } from '../src/resonite/presence.ts'

test('daily totals and peaks survive a file reopen and reset at midnight JST', t => {
  const dir = mkdtempSync(join(tmpdir(),'role-metrics-'))
  const file = join(dir,'test.db')
  let db = new DatabaseSync(file)
  t.after(()=>{ db.close(); rmSync(dir,{recursive:true,force:true}) })
  let now = Date.parse('2026-01-31T14:59:59Z')
  t.mock.method(Date,'now',()=>now)
  let m = dailyMetrics(db,()=>assert.fail())
  m.count('auto')
  m.count('manual')
  m.count('discord')
  m.observe({waiting:10,longest:125})
  db.close()
  db = new DatabaseSync(file)
  m = dailyMetrics(db,()=>assert.fail())
  m.count('auto')
  const q = {waiting:1,longest:3}
  m.observe(q)
  now += 1000
  m.observe(q)
  m.count('contacts')
  const [today,yesterday] = m.summary(q,now).split('昨日')
  assert.match(today,/02-01 JST/)
  assert.match(today,/待ち最大 1人 ・ 最長 3秒/)
  assert.match(today,/Resonite 1件.*連絡先 1/)
  assert.match(yesterday,/01-31 JST/)
  assert.match(yesterday,/待ち最大 10人 ・ 最長 2分5秒/)
  assert.match(yesterday,/Resonite 3件.*自動 2.*有効化 1/)
  assert.match(yesterday,/Discord REST 応答 1件/)
})

test('deduplicates state changes, separates inference and poll corrections, measures eligible waits', t=>{
  let now = 0
  t.mock.method(Date,'now',()=>now)
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const m = dailyMetrics(db,()=>assert.fail())
  const p = trackPresence(()=>{},new Map(),m)
  const id = 'U-secret'
  p.watch([id,'U-other'])
  p.setFriends(new Set([id]))
  now = 30000
  p.watch([id])
  assert.deepEqual(p.queue(),{waiting:1,longest:30})
  const emit = (onlineStatus:string)=>p.receive({userId:id,onlineStatus})
  emit('Online')
  emit('Busy')
  emit('Offline')
  now += 3600000
  const task = p.nextRequest()!
  emit('Online')
  task.complete(true)
  now += 2700000
  p.nextRequest()!.complete(true)
  now += 15000
  p.watch([id])
  now += 285000
  p.nextRequest()!.complete(true)
  now += 15000
  p.watch([id])
  const report = m.summary(p.queue(),now)
  assert.match(report,/通知で変更 1.*照会で補正（推定） 1.*オフライン推定 1/)
  assert.match(report,/自動 3/)
  assert.match(report,/有効通知 4件（自発通知の推定 3 \/ 照会関連 1）/)
  assert.match(report,/照会応答（推定）あり 1 ・ なし 2/)
  assert.match(report,/待ち最大 1人 ・ 最長 30秒/)
  assert.doesNotMatch(report,/U-secret/)
})

test('legacy state, same-state notices and inferred offline survive a SQLite reopen until confirmed or forgotten', t=>{
  const dir = mkdtempSync(join(tmpdir(),'role-state-'))
  const file = join(dir,'test.db')
  let db = new DatabaseSync(file)
  t.after(()=>{ db.close(); rmSync(dir,{recursive:true,force:true}) })
  db.exec("CREATE TABLE last_presence(res TEXT PRIMARY KEY,state TEXT NOT NULL); INSERT INTO last_presence VALUES('U-a','online')")
  let now = Date.parse('2026-12-24T13:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const id = 'U-a'
  function start() {
    const p = trackPresence(()=>{},presenceStore(db),dailyMetrics(db,()=>assert.fail()))
    p.watch([id])
    p.setFriends(new Set([id]))
    return p
  }
  let p = start()
  assert.equal(p.getPresence(id).state,'online')
  assert.equal(p.getDiagnostics(id).receivedAt,undefined)
  p.receive({userId:id,onlineStatus:'Busy'})
  const last = now
  now += 2*3600000
  for (let i=0;i<2;i++) {
    p.nextRequest()!.complete(true)
    now += 15000
    p.watch([id])
    now += 285000
  }
  db.close()
  db = new DatabaseSync(file)
  p = start()
  assert.equal(p.getDiagnostics(id).receivedAt,last)
  assert.equal(p.getPresence(id).state,'offline')
  assert.match(statusText('offline',p.getDiagnostics(id)),/オフラインと推定/)
  const summary = dailyMetrics(db,()=>assert.fail()).summary(p.queue(),now)
  const [today,yesterday] = summary.split('昨日')
  assert.match(today,/あり 0 ・ なし 2/)
  assert.match(yesterday,/有効通知 1件（自発通知の推定 1 \/ 照会関連 0）/)
  p.receive({userId:id,onlineStatus:'Offline'})
  p = start()
  assert.equal(p.getDiagnostics(id).inferred,false)
  assert.equal(p.getDiagnostics(id).receivedAt,now)
  p.forget(id)
  assert.equal(start().getDiagnostics(id).receivedAt,undefined)
})

test('late notice counts one timeout, failed and interrupted requests do not', t=>{
  let now=0
  t.mock.method(Date,'now',()=>now)
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const m = dailyMetrics(db,()=>assert.fail())
  const p = trackPresence(()=>{},new Map(),m)
  const id='U-a'
  p.watch([id])
  p.setFriends(new Set([id]))
  p.nextRequest()!.complete(true)
  now += 15000
  p.receive({userId:id,onlineStatus:'Offline'})
  p.watch([id])
  p.activate(id)
  p.nextRequest()!.complete(false)
  p.activate(id)
  p.nextRequest()!.complete(true)
  p.setFriends(undefined)
  now += 16000
  p.watch([id])
  const report = m.summary(p.queue(),now)
  assert.match(report,/有効通知 1件（自発通知の推定 1 \/ 照会関連 0）/)
  assert.match(report,/あり 0 ・ なし 1/)
})

test('multiple events, a delayed acknowledgement and a buffered event keep their JST receive dates', t=>{
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.parse('2026-12-25T14:59:59Z')
  t.mock.method(Date,'now',()=>now)
  const m = dailyMetrics(db,()=>assert.fail())
  const p = trackPresence(()=>{},new Map(),m)
  const q = trackPresence(()=>{},new Map(),m)
  const id = 'U-active'
  p.watch([id])
  p.setFriends(new Set([id]))
  q.watch(['U-buffered'])
  q.receive({userId:'U-buffered',onlineStatus:'Online'})
  const task = p.nextRequest()!
  p.receive({userId:id,onlineStatus:'Online'})
  now += 2000
  task.complete(true)
  q.setFriends(new Set(['U-buffered']))
  p.receive({userId:id,onlineStatus:'Away'})
  p.receive({userId:id,onlineStatus:'Busy'})
  now += 15000
  p.watch([id])
  p.receive({userId:id,onlineStatus:'Online'})
  const [today,yesterday] = m.summary(p.queue(),now).split('昨日')
  assert.match(yesterday,/有効通知 2件（自発通知の推定 1 \/ 照会関連 1）/)
  assert.match(yesterday,/あり 1 ・ なし 0/)
  assert.match(today,/有効通知 3件（自発通知の推定 1 \/ 照会関連 2）/)
  assert.match(today,/あり 0 ・ なし 0/)
  assert.match(today,/通知で変更 0/)
})

test('upgrading retains legacy daily counters and distinguishes missing measurements from zero', t=>{
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`CREATE TABLE daily_metrics(day TEXT, metric TEXT, value INTEGER, PRIMARY KEY(day,metric));
    INSERT INTO daily_metrics VALUES('2026-12-24','discord',34),('2026-12-25','auto',10)`)
  let now = Date.parse('2026-12-25T03:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const start = Math.floor(now/1000)
  dailyMetrics(db,()=>assert.fail())
  now += 3600000
  const m = dailyMetrics(db,()=>assert.fail())
  const [today,yesterday] = m.summary({waiting:0,longest:0},now).split('昨日')
  assert.ok(today.includes('<t:'+start+':t> から集計'))
  assert.match(today,/有効通知 0件/)
  assert.match(today,/自動 10/)
  assert.match(yesterday,/計測開始前/)
  assert.match(yesterday,/Discord REST 応答 34件/)
  assert.doesNotMatch(yesterday,/有効通知 0件|ロール書込成功/)
})
