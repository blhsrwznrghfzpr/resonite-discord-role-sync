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
  assert.match(report,/待ち最大 1人 ・ 最長 30秒/)
  assert.doesNotMatch(report,/U-secret/)
})
