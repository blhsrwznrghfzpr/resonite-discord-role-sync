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
  return {
    get(id: string) { return read.get(id)?.state as State | undefined },
    set(id: string, state: State) { write.run(id, state) },
    delete(id: string) { remove.run(id) }
  }
}
