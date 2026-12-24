import type { DatabaseSync } from 'node:sqlite'
import { changes, type Link, type Target } from './policy.ts'

type Applied = { discord:string, res:string, goal:string, role:string | null, at:number }
type Roles = { online:string, offline:string }
type Send = (discord:string, role:string, add:boolean) => Promise<void>

export function delivery(db: DatabaseSync, get: (discord:string) => Link | undefined,
  desired: (link: Link) => Target, warn: () => void) {
  db.exec(`CREATE TABLE IF NOT EXISTS role_delivery(
    discord TEXT PRIMARY KEY, res TEXT NOT NULL, goal TEXT NOT NULL, role TEXT, at INTEGER NOT NULL
  )`)
  const save = db.prepare('INSERT OR REPLACE INTO role_delivery VALUES(?,?,?,?,?)')
  const applied = new Map<string, Applied>()
  const syncedAt = new Map<string,number>()
  function record(link: Link, goal:string, role:string | null = null) {
    const { discord, res } = link
    const at = Date.now()
    save.run(discord,res,goal,role,at)
    applied.set(discord,{discord,res,goal,role,at})
    if (goal === 'online' || goal === 'offline') syncedAt.set(discord,at)
    else syncedAt.delete(discord)
  }
  for (const row of db.prepare('SELECT * FROM role_delivery').all() as Applied[]) {
    applied.set(row.discord,row)
    if (row.goal === 'online' || row.goal === 'offline') syncedAt.set(row.discord,row.at)
  }
  const pending = new Map<string,number>()
  let nextBackground = 0

  function schedule(links: Link[], restored: (link:Link) => boolean = () => false) {
    const now = Date.now()
    let candidate: {id:string, at:number} | undefined
    for (const link of links) {
      const id = link.discord
      const goal = desired(link)
      if (goal === 'hold' || pending.has(id)) continue
      const last = applied.get(id)
      if (last?.res === link.res && last.goal === goal) continue

      // Only missing receipts and failed member lookups need background delivery.
      // A different member's retry delay must not block this slot.
      const absent = last?.goal === 'absent' && last.res === link.res
      if (absent && (goal === 'clear' || now - last.at < 3600000)) continue
      if (absent || (!last && (restored(link) || goal === 'clear'))) {
        if (now < nextBackground) continue
        // Preserve retry order across restarts even when the queue exceeds an hour.
        const at = last?.at ?? -Infinity
        if (!candidate || at < candidate.at) candidate = {id,at}
        continue
      }
      pending.set(id,0)
    }
    if (candidate) {
      nextBackground = now + 60000
      pending.set(candidate.id,0)
    }
  }

  async function flush(roles: Roles, send: Send) {
    // A receipt covers only the ID actually granted. A replacement may have
    // been created before a crash, so compare persisted IDs on startup too.
    for (const {discord, goal, role} of applied.values()) {
      if ((goal === 'online' || goal === 'offline') && role !== roles[goal]) {
        const link = get(discord)
        if (link) invalidate(link)
      }
    }
    for (const [id, retry] of [...pending]) {
      if (Date.now() < retry) continue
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
        record(link,goal,goal === 'clear' ? null : roles[goal])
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
