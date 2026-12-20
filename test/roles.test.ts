import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { displayRoles, DisplayRoleError } from '../src/roles.ts'

function fixture() {
  const db = new DatabaseSync(':memory:')
  const resolve = displayRoles(db)
  const roles = new Map<string, {
    id: string, name: string, editable: boolean, permissions: { bitfield: bigint }
  }>()
  let count = 0
  const source: Parameters<typeof resolve>[0] = {
    guildId: 'guild', roles, hasOverride: () => false,
    async create(options) {
      assert.equal(options.permissions, 0n)
      assert.equal(options.hoist, false)
      assert.equal(options.mentionable, false)
      const role = { id: String(++count), name: options.name, editable: true, permissions: {bitfield: 0n} }
      roles.set(role.id, role)
      return role
    }
  }
  return { db, roles, source, resolve }
}

test('first sync creates roles and persists both IDs across restarts and renames', async () => {
  const { db, roles, source, resolve } = fixture()
  assert.equal(roles.size, 0)
  const ids = await resolve(source)
  assert.deepEqual(ids, {online:'1', offline:'2'})
  assert.deepEqual([...roles.values()].map(r => r.name), ['Resonite Online', 'Resonite Offline'])
  roles.get('1')!.name = 'Renamed'
  assert.deepEqual(await displayRoles(db)(source), ids)
  assert.deepEqual(await resolve(source), ids)
  assert.equal(roles.size, 2)
})

test('a failed second creation is retried independently and deleted roles are replaced', async () => {
  const { db, roles, source, resolve } = fixture()
  const create = source.create
  await assert.rejects(resolve({...source, async create(options) {
    if (roles.size) throw Error('creation failed')
    return create(options)
  }}), /creation failed/)
  assert.deepEqual(await displayRoles(db)(source), {online:'1', offline:'2'})
  roles.delete('1')
  assert.deepEqual(await resolve(source), {online:'3', offline:'2'})
  assert.equal(roles.size, 2)
})

test('name collisions including a lost creation response never cause adoption or duplication', async () => {
  const { roles, source, resolve } = fixture()
  await assert.rejects(resolve({...source, async create(options) {
    await source.create(options)
    throw Error('lost response')
  }}), /lost response/)
  await assert.rejects(resolve(source), /Untracked role/)
  assert.equal(roles.size, 1)
})

test('unsafe tracked roles block sync before any replacement is created', async () => {
  const { roles, source, resolve } = fixture()
  await resolve(source)
  roles.delete('1')
  const role = roles.get('2')!
  role.editable = false
  await assert.rejects(resolve(source), DisplayRoleError)
  role.editable = true
  role.permissions.bitfield = 1n
  await assert.rejects(resolve(source), DisplayRoleError)
  role.permissions.bitfield = 0n
  await assert.rejects(resolve({...source, hasOverride: () => true}), DisplayRoleError)
  assert.equal(roles.size, 1)
})
