import type { DatabaseSync } from 'node:sqlite'
import { changes, type Link, type Target } from './policy.ts'

type Applied = { discord:string, res:string, goal:string, at:number }
type Roles = { online:string, offline:string }
type Send = (discord:string, role:string, add:boolean) => Promise<void>

export function delivery(db: DatabaseSync, get: (discord:string) => Link | undefined,
  desired: (link: Link) => Target, warn: () => void) {
  db.exec(`CREATE TABLE IF NOT EXISTS delivery(
    discord TEXT PRIMARY KEY, res TEXT NOT NULL, goal TEXT NOT NULL, at INTEGER NOT NULL
  )`)
  const save = db.prepare('INSERT OR REPLACE INTO delivery VALUES(?,?,?,?)')
  const applied = new Map<string, Applied>()
  const syncedAt = new Map<string,number>()
  function record(link: Link, goal:string) {
    const { discord, res } = link
    const at = Date.now()
    save.run(discord,res,goal,at)
    applied.set(discord,{discord,res,goal,at})
    if (goal === 'online' || goal === 'offline') syncedAt.set(discord,at)
    else syncedAt.delete(discord)
  }
  for (const row of db.prepare('SELECT * FROM delivery').all() as Applied[]) {
    applied.set(row.discord,row)
    if (row.goal === 'online' || row.goal === 'offline') syncedAt.set(row.discord,row.at)
  }
  const pending = new Map<string,number>()
  let nextRepair = 0

  function schedule(links: Link[], restored: (link:Link) => boolean = () => false) {
    let oldest = Infinity
    let repair: string | undefined
    const now = Date.now()
    for (const link of links) {
      const id = link.discord
      const goal = desired(link)
      const last = applied.get(id)
      if (goal === 'hold' || pending.has(id)) continue
      // Cached state alone is not a new event. Reapply it on the bounded rotation.
      if (!last && (restored(link) || goal === 'clear')) {
        if (now >= nextRepair && oldest > -Infinity) {
          repair = id
          oldest = -Infinity
        }
        continue
      }
      if (last?.goal === 'absent' && last.res === link.res && now - last.at < 3600000) continue
      if (last?.goal === 'absent' && goal === 'clear') continue
      if (last?.goal !== 'absent' && (last?.goal !== goal || last.res !== link.res)) {
        pending.set(id,0)
        continue
      }
      if (goal !== 'clear' && now >= nextRepair && last.at < oldest && now - last.at >= 60000) {
        oldest = last.at
        repair = id
      }
    }
    if (repair && now >= nextRepair && !pending.size) {
      nextRepair = now + 60000
      pending.set(repair,0)
    }
  }

  async function flush(roles: Roles, send: Send) {
    let remaining = 5
    for (const [id, retry] of pending) {
      if (Date.now() < retry) continue
      if (remaining-- <= 0) break
      const link = get(id)
      const goal = link && desired(link)
      if (!link || !goal || goal === 'hold') { pending.delete(id); continue }
      // A crash between the two writes must never count as a successful delivery.
      record(link,'pending')
      try {
        const current = () => {
          const latest = get(id)
          return latest && latest.res === link.res && desired(latest) === goal
        }
        for (const step of changes(goal,roles.online,roles.offline)) {
          if (!current()) break
          await send(id,step.id,step.add)
        }
        if (!current()) continue
        record(link,goal)
        pending.delete(id)
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 10007) {
          record(link,'absent')
          pending.delete(id)
        } else {
          pending.set(id,Date.now() + 60000)
          warn()
        }
      }
    }
  }
  function invalidate(link: Link) {
    record(link,'pending')
    pending.set(link.discord,0)
  }
  return { schedule, flush, invalidate, syncedAt, hasWork: () => pending.size > 0 }
}
