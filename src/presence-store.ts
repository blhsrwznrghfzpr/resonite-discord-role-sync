import type { DatabaseSync } from 'node:sqlite'
import type { State } from './resonite/index.ts'

export function presenceStore(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS last_presence(
    res TEXT PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('online','offline'))
  )`)
  const read = db.prepare('SELECT state FROM last_presence WHERE res=?')
  const write = db.prepare(`INSERT INTO last_presence(res,state) VALUES(?,?)
    ON CONFLICT(res) DO UPDATE SET state=excluded.state WHERE state<>excluded.state`)
  const remove = db.prepare('DELETE FROM last_presence WHERE res=?')
  db.exec('CREATE TABLE IF NOT EXISTS status_attempt(res TEXT PRIMARY KEY, at INTEGER NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS automatic_request(singleton INTEGER PRIMARY KEY CHECK(singleton=1), at INTEGER NOT NULL)')
  const automatic = db.prepare('SELECT at FROM automatic_request WHERE singleton=1')
  const update = db.prepare('INSERT OR REPLACE INTO automatic_request VALUES(1,?)')
  const last = db.prepare('SELECT at FROM status_attempt WHERE res=?')
  const attempt = db.prepare('INSERT OR REPLACE INTO status_attempt VALUES(?,?)')
  const forget = db.prepare('DELETE FROM status_attempt WHERE res=?')
  return {
    lastAutomatic() { return automatic.get()?.at as number | undefined },
    markAutomatic(at:number) { update.run(at) },
    lastAttempt(id:string) { return last.get(id)?.at as number | undefined },
    attempted(id:string, at:number) { attempt.run(id,at) },
    get(id: string) { return read.get(id)?.state as State | undefined },
    set(id: string, state: State) { write.run(id, state) },
    delete(id: string) { remove.run(id); forget.run(id) }
  }
}

export function usernameStore(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS usernames(res TEXT PRIMARY KEY, name TEXT NOT NULL)')
  const all = db.prepare('SELECT res,name FROM usernames').all() as {res:string,name:string}[]
  const names = new Map(all.map(row => [row.res,row.name]))
  const write = db.prepare('INSERT OR REPLACE INTO usernames VALUES(?,?)')
  return {
    get(id:string) { return names.get(id) },
    set(id:string, name:string) {
      if (names.get(id) === name) return
      write.run(id,name)
      names.set(id,name)
    }
  }
}
