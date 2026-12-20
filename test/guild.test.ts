import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { guildSelector } from '../src/guild.ts'
import { displayRoles } from '../src/roles.ts'
import { registrations } from '../src/registration.ts'

function database() {
  const db = new DatabaseSync(':memory:')
  displayRoles(db)
  registrations(db, async () => 'mutual', false, () => {})
  return db
}

const first = { available: true }
const other = { available: true }

test('waits for an invite and handles a late join without a restart', () => {
  const db = database()
  const select = guildSelector(db, 'unused-old-setting')
  const guilds = new Map<string, typeof first>()
  assert.match(String(select(guilds)), /invite/)
  guilds.set('a', first)
  assert.equal(select(guilds), first)
  guilds.set('b', other)
  assert.equal(select(guilds), first)
  guilds.delete('a')
  assert.match(String(select(guilds)), /saved/)
  assert.match(String(guildSelector(db)(guilds)), /saved/)
  guilds.set('a', first)
  assert.equal(guildSelector(db)(guilds), first)
})

test('never picks the first of multiple servers or binds to an unavailable server', () => {
  const select = guildSelector(database())
  const guilds = new Map([['a', { available: false }], ['b', other]])
  assert.match(String(select(guilds)), /Multiple/)
  guilds.delete('b')
  assert.match(String(select(guilds)), /available/)
  guilds.clear()
  guilds.set('b', other)
  assert.equal(select(guilds), other)
})

test('upgrades using the existing display roles even if only a different server is connected', () => {
  const db = database()
  db.exec("INSERT INTO display_roles VALUES('a','online','role1'),('a','offline','role2')")
  const select = guildSelector(db)
  assert.match(String(select(new Map([['b', other]]))), /saved/)
  assert.equal(select(new Map([['a', first], ['b', other]])), first)
})

test('legacy registrations without roles cannot migrate to an unrelated server', () => {
  const db = database()
  db.exec("INSERT INTO links VALUES('member','U-member',1)")
  assert.throws(() => guildSelector(db), /existing registrations/)
  const select = guildSelector(db, 'a')
  assert.match(String(select(new Map([['b', other]]))), /saved/)
  assert.equal(guildSelector(db)(new Map([['a', first]])), first)
})
