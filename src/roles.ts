import type { DatabaseSync } from 'node:sqlite'
import type { State } from './policy.ts'

const names = { online: 'Resonite Online', offline: 'Resonite Offline' }
const states = ['online', 'offline'] as const

type DisplayRole = {
  id: string
  name: string
  editable: boolean
  permissions: { bitfield: bigint }
}
type RoleSource = {
  guildId: string
  roles: ReadonlyMap<string, DisplayRole>
  hasOverride: (id: string) => boolean
  create: (options: {
    name: string, permissions: bigint, hoist: boolean, mentionable: boolean, reason: string
  }) => Promise<DisplayRole>
}

export class DisplayRoleError extends Error {}

export function displayRoles(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS display_roles(
    guild_id TEXT NOT NULL, state TEXT NOT NULL, role_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY(guild_id, state)
  )`)
  const read = db.prepare('SELECT role_id FROM display_roles WHERE guild_id=? AND state=?')
  const save = db.prepare(`INSERT INTO display_roles(guild_id,state,role_id) VALUES(?,?,?)
    ON CONFLICT(guild_id,state) DO UPDATE SET role_id=excluded.role_id`)

  return async function resolve(source: RoleSource, dry: boolean) {
    const { guildId, roles, hasOverride } = source
    const ids: Partial<Record<State, string>> = {}
    function check(role: DisplayRole) {
      if (role.id === guildId || !role.editable || role.permissions.bitfield !== 0n || hasOverride(role.id)) {
        throw new DisplayRoleError('Display roles must be editable without permissions or channel overrides')
      }
    }

    // A matching name alone does not prove that the bot owns a role.
    for (const state of states) {
      const row = read.get(guildId, state)
      const role = row && roles.get(String(row.role_id))
      if (role) {
        check(role)
        ids[state] = role.id
      } else if ([...roles.values()].some(r => r.name === names[state])) {
        throw new DisplayRoleError(`Untracked role named ${names[state]} already exists. Rename it before retrying.`)
      }
    }
    for (const state of states) {
      if (ids[state]) continue
      if (dry) return
      const role = await source.create({
        name: names[state], permissions: 0n, hoist: false, mentionable: false,
        reason: 'Resonite presence display'
      })
      // Persist each success before attempting the other role.
      save.run(guildId, state, role.id)
      check(role)
      ids[state] = role.id
    }
    return { online: ids.online!, offline: ids.offline! }
  }
}
