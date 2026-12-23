import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { registrations } from '../src/registration.ts'

type Request = Parameters<typeof registrations>[1]
function setup(request: Request) {
  const db = new DatabaseSync(':memory:')
  return registrations(db, request, () => {})
}

test('enable registers the caller directly for every successful contact outcome', async () => {
  for (const result of ['sent', 'pending', 'accepted', 'mutual'] as const) {
    const links = setup(async (user, active) => {
      assert.equal(user, 'U-abc')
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

test('failure leaves no new registration and preserves existing data', async () => {
  const db = new DatabaseSync(':memory:')
  const old = registrations(db, async () => 'mutual', () => {})
  await old.enable('a', 'U-old')
  old.disable('a')
  for (const result of ['blocked','busy','cooldown','unknown','cancelled'] as const) {
    const links = registrations(db, async () => {
      return result
    }, () => assert.fail())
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
  const links = setup(async (_, active) => {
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

test('exact username lookup stores the canonical ID and prevents duplicate links', async t => {
  const urls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url)
    return Response.json({ username:'テスト A', id:'U-123' })
  })
  const sent: string[] = []
  const links = setup(async id => { sent.push(id); return 'sent' })
  await links.enable('a', null, ' テスト A ')
  assert.deepEqual(urls, ['https://api.resonite.com/users/' + encodeURIComponent('テスト A') + '?byUsername=true'])
  assert.equal(links.get('a')?.res, 'U-123')
  await links.enable('b', 'U-123')
  await links.enable('b', null, 'テスト A')
  assert.deepEqual(sent, ['U-123'])
})

test('missing or conflicting options, bad responses and partial matches never send requests', async t => {
  const responses = [
    Response.json({username:'Alice2', id:'U-123'}),
    Response.json({username:'alice', id:'U-123'}),
    Response.json({username:'Alice', id:'invalid'}),
    new Response(null, {status:404}), new Response(null, {status:500})
  ]
  let lookups = 0
  t.mock.method(globalThis, 'fetch', async () => responses[lookups++])
  const links = setup(async () => assert.fail())
  await links.enable('a', null)
  await links.enable('a', 'U-123', 'Alice')
  await links.enable('a', null, '..')
  assert.equal(lookups, 0)
  for (const _ of responses) await links.enable('a', null, 'Alice')
  assert.equal(lookups, responses.length)
  assert.equal(links.all().length, 0)
})

test('disable during lookup cancels the original attempt even after another enable', async t => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  t.mock.method(globalThis, 'fetch', async () => {
    await gate
    return Response.json({username:'Alice', id:'U-123'})
  })
  const sent: string[] = []
  const links = setup(async id => { sent.push(id); return 'mutual' })
  const first = links.enable('a', null, 'Alice')
  links.disable('a')
  const second = links.enable('a', null, 'Alice')
  release()
  assert.match(String(await first), /取り消し/)
  await second
  assert.deepEqual(sent, ['U-123'])
})

test('bare enable resumes only the caller’s saved account after a restart', async () => {
  const db = new DatabaseSync(':memory:')
  const original = registrations(db, async () => 'mutual', () => {})
  await original.enable('a','U-Alice')
  original.disable('a')
  const requested: string[] = []
  const resumed = registrations(db, async value => {
    requested.push(value)
    return 'mutual'
  }, previous => assert.equal(previous?.enabled, 0))
  assert.match(String(await resumed.enable('b', null, null)), /初回/)
  await resumed.enable('a', 'U-other', 'Alice')
  await resumed.enable('a', ' ')
  assert.deepEqual(requested, [])
  const result = await resumed.enable('a', null, null)
  assert.ok(typeof result === 'object' && result.resumed && result.res === 'U-Alice')
  assert.deepEqual(requested, ['U-Alice'])
  assert.equal(resumed.get('a')?.enabled, 1)
})

test('failed or cancelled resume keeps the saved link disabled', async () => {
  const db = new DatabaseSync(':memory:')
  const original = registrations(db, async () => 'mutual', () => {})
  await original.enable('a','U-Alice')
  original.disable('a')
  const blocked = registrations(db, async () => 'blocked', () => assert.fail())
  await blocked.enable('a')
  assert.equal(blocked.get('a')?.enabled, 0)
  const retry = registrations(db, async () => 'mutual', () => {})
  const pending = retry.enable('a')
  retry.disable('a')
  assert.match(String(await pending), /取り消し/)
  assert.equal(retry.get('a')?.res, 'U-Alice')
  assert.equal(retry.get('a')?.enabled, 0)
})
