import type { DatabaseSync } from 'node:sqlite'

// Registrations are shared by one server. Never carry them to a new invite.
export function guildSelector(db: DatabaseSync, legacyId?: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS sync_guild(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), guild_id TEXT NOT NULL
  )`)
  const saved = db.prepare('SELECT guild_id FROM sync_guild').get()
  let id = saved && String(saved.guild_id)
  const save = db.prepare('INSERT INTO sync_guild(singleton,guild_id) VALUES(1,?)')
  if (!id) {
    const previous = db.prepare('SELECT DISTINCT guild_id FROM display_roles').all()
    if (previous.length > 1) throw Error('Multiple servers found in the role database')
    if (previous.length) id = String(previous[0].guild_id)
    else if (db.prepare('SELECT 1 FROM links LIMIT 1').get()) {
      // Older dry runs could store registrations without creating display roles.
      if (!legacyId) throw Error('Cannot identify the server for existing registrations')
      id = legacyId
    }
    if (id) save.run(id)
  }

  return function select<T extends { available: boolean }>(guilds: ReadonlyMap<string, T>) {
    if (!id) {
      if (!guilds.size) return 'Waiting for a Discord server invite'
      if (guilds.size !== 1) return 'Multiple Discord servers found. Keep the bot in one server to start.'
      const [candidate] = guilds.keys()
      if (!guilds.get(candidate)?.available) return 'Waiting for the Discord server to become available'
      save.run(candidate)
      id = candidate
    }
    const guild = guilds.get(id)
    return guild?.available ? guild : 'Waiting for the saved Discord server to become available'
  }
}
