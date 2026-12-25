import type { DatabaseSync } from 'node:sqlite'

type Counter = 'push' | 'correction' | 'inferred' | 'auto' | 'manual' |
  'contacts' | 'other' | 'discord' | 'unsolicited' | 'answered' | 'unanswered' |
  'reconnect' | 'added' | 'removed'
export type Queue = { waiting:number, longest:number }
export type Metrics = { count:(key:Counter)=>void, observe:(queue:Queue)=>void }

function day(at:number) {
  return new Date(at + 9 * 3600000).toISOString().slice(0,10)
}

function duration(seconds:number) {
  return seconds < 60 ? seconds+'秒' : Math.floor(seconds/60)+'分'+seconds%60+'秒'
}

export function dailyMetrics(db: DatabaseSync, warn:()=>void) {
  db.exec(`CREATE TABLE IF NOT EXISTS daily_metrics(
    day TEXT NOT NULL, metric TEXT NOT NULL, value INTEGER NOT NULL,
    PRIMARY KEY(day,metric)
  )`)
  const increment = db.prepare(`INSERT INTO daily_metrics VALUES(?,?,1)
    ON CONFLICT(day,metric) DO UPDATE SET value=value+1`)
  const peak = db.prepare(`INSERT INTO daily_metrics VALUES(?,?,?)
    ON CONFLICT(day,metric) DO UPDATE SET value=max(value,excluded.value)`)
  const read = db.prepare('SELECT metric,value FROM daily_metrics WHERE day=?')
  function totals(date:string) {
    const rows = read.all(date) as {metric:string,value:number}[]
    return Object.fromEntries(rows.map(r=>[r.metric,r.value])) as Record<string,number>
  }
  let date = ''
  let maxWaiting = 0, maxLongest = 0
  function count(key:Counter) {
    try { increment.run(day(Date.now()),key) } catch { warn() }
  }
  function observe({waiting,longest}:Queue) {
    const today = day(Date.now())
    try {
      if (today !== date) {
        const saved = totals(today)
        maxWaiting = saved.waiting ?? 0
        maxLongest = saved.longest ?? 0
        date = today
      }
      if (waiting > maxWaiting) {
        peak.run(today,'waiting',waiting)
        maxWaiting = waiting
      }
      if (longest > maxLongest) {
        peak.run(today,'longest',longest)
        maxLongest = longest
      }
    } catch { warn() }
  }
  function summary(queue:Queue, now:number) {
    const lines = ['**自動照会待ち**　'+queue.waiting+'人 ・ 最長 '+duration(queue.longest)]
    for (const offset of [0,1]) {
      const date = day(now-offset*86400000)
      const data = totals(date)
      const title = '**'+(offset ? '昨日' : '今日')+'（'+date.slice(5)+' JST）**'
      if (!Object.keys(data).length) {
        lines.push(title+'　記録なし')
        continue
      }
      const n = (key:Counter|'waiting'|'longest') => data[key] ?? 0
      const res = n('auto')+n('manual')+n('contacts')+n('other')
      lines.push(title,
        'SignalR 有効通知 '+(n('unsolicited')+n('answered'))+'件（自発通知の推定 '+n('unsolicited')+'）・ 再接続 '+n('reconnect')+'回',
        '照会応答（推定）あり '+n('answered')+' ・ なし '+n('unanswered'),
        '通知で変更 '+n('push')+' ・ 照会で補正（推定） '+n('correction')+' ・ オフライン推定 '+n('inferred'),
        '待ち最大 '+n('waiting')+'人 ・ 最長 '+duration(n('longest')),
        'Resonite '+res+'件（自動 '+n('auto')+' / 有効化 '+n('manual')+' / 連絡先 '+n('contacts')+' / その他 '+n('other')+'）',
        'Discord REST 応答 '+n('discord')+'件 ・ ロール書込成功（付与 '+n('added')+' / 解除 '+n('removed')+'）')
    }
    return lines.join('\n')
  }
  return {count,observe,summary}
}
