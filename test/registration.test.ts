import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { registrations } from '../src/registration.ts'

type Request = Parameters<typeof registrations>[1]
function setup(request: Request, dry = false) {
  const db = new DatabaseSync(':memory:')
  return registrations(db, request, dry, () => {})
}

test('enable registers the caller directly for every successful contact outcome', async () => {
  for (const result of ['sent', 'pending', 'accepted', 'mutual'] as const) {
    const links = setup(async (user, dry, active) => {
      assert.equal(user, 'U-abc')
      assert.equal(dry, false)
      assert.ok(active())
      return result
    })
    await links.enable('caller', ' U-abc ')
    await links.enable('caller', 'U-abc')
    assert.deepEqual(links.all().map(row => ({...row})), [{discord:'caller',res:'U-abc',enabled:1}])
  }
})

test('invalid ID, duplicate owner and replacing an active ID do not send requests', async () => {
  let calls = 0
  const links = setup(async () => { calls++; return 'mutual' })
  await links.enable('a', 'name')
  assert.equal(links.all().length, 0)
  await links.enable('a', 'U-1')
  await links.enable('a', 'U-2')
  await links.enable('b', 'U-1')
  links.disable('a')
  await links.enable('b', 'U-1')
  assert.equal(calls, 1)
  assert.equal(links.get('a')?.res, 'U-1')
  assert.equal(links.get('b'), undefined)
  await links.enable('a', 'U-2')
  assert.equal(links.get('a')?.res, 'U-2')
  assert.equal(links.get('a')?.enabled, 1)
})

test('failure or preview leaves no new registration and preserves existing data', async () => {
  const db = new DatabaseSync(':memory:')
  const old = registrations(db, async () => 'mutual', false, () => {})
  await old.enable('a', 'U-old')
  old.disable('a')
  for (const result of ['preview','blocked','busy','cooldown','unknown','cancelled'] as const) {
    const links = registrations(db, async (_, dry) => {
      assert.equal(dry, result === 'preview')
      return result
    }, result === 'preview', () => assert.fail())
    await links.enable('b','U-new')
    await links.enable('a','U-new')
    assert.equal(links.get('b'), undefined)
    assert.equal(links.get('a')?.enabled, 0)
    assert.equal(links.get('a')?.res, 'U-old')
  }
  await old.enable('a', 'U-old')
  assert.equal(old.get('a')?.enabled, 1)
})

test('concurrent attempts reserve both IDs and disable cancels a first registration', async () => {
  let calls = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const links = setup(async (_, __, active) => {
    calls++
    if (calls === 1) {
      await gate
      assert.equal(active(), false)
    }
    return 'sent'
  })
  const first = links.enable('a','U-1')
  await links.enable('b','U-1')
  await links.enable('a','U-2')
  assert.equal(calls, 1)
  links.disable('a')
  release()
  await first
  assert.equal(links.get('a'), undefined)
  await links.enable('b','U-1')
  assert.equal(links.get('b')?.enabled, 1)
})
