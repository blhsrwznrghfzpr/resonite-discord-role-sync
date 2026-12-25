import test from 'node:test'
import assert from 'node:assert/strict'
import { PermissionFlagsBits, PermissionsBitField } from 'discord.js'
import { debugListReply } from '../src/debug-list.ts'
import { listDestination } from '../src/list.ts'
import { DatabaseSync } from 'node:sqlite'
import { dailyMetrics } from '../src/metrics.ts'
import type { Presence, PresenceDiagnostics } from '../src/resonite/index.ts'

const admin = new PermissionsBitField(PermissionFlagsBits.Administrator)
const owner = '12345'
const link = (n: number) => ({ res:'U-' + n, discord:String(n), enabled:1 })

function fixture(count: number) {
  const links = Array.from({length:count}, (_,i) => link(i + 1))
  const states = new Map<string, Presence>()
  const diagnostics = new Map<string, PresenceDiagnostics>()
  return {
    links, states, diagnostics,
    all: () => links,
    res: {
      connectionState: () => 'connected' as const,
      subscriptionStatus: () => undefined,
      getPresence: (id: string): Presence => states.get(id) ?? {mutual:true, state:'online'},
      getDiagnostics: (id: string) => diagnostics.get(id) ?? {},
      contactName: (id: string) => 'User' + id.slice(2)
    },
    syncedAt: new Map(links.map(l => [l.discord,Date.now()]))
  }
}

test('checks administrator permission before reading any registrations, including on refresh', () => {
  const source = fixture(1)
  assert.match(debugListReply(owner,1,admin,source).embeds[0].toJSON().fields![0].value, /User1/)
  source.all = () => { throw Error('unauthorized read') }
  for (const perms of [null, new PermissionsBitField(PermissionFlagsBits.ManageGuild)]) {
    const view = debugListReply(owner,1,perms,source)
    assert.match(view.embeds[0].toJSON().description!, /管理者のみ/)
    assert.deepEqual(view.components, [])
  }
})

test('diagnoses cached decisions, causes and timestamps from the local cache', t => {
  t.mock.method(Date, 'now', () => 1000000)
  const source = fixture(7)
  source.states.set('U-2', {mutual:true,state:'offline'})
  source.states.set('U-3', {mutual:true,state:'offline'})
  source.diagnostics.set('U-3', {reason:'inferredOffline', requestedAt:800000})
  source.states.set('U-4', {mutual:false,state:undefined})
  source.states.set('U-5', {mutual:undefined,state:undefined})
  source.diagnostics.set('U-5', {reason:'disconnected'})
  source.states.set('U-6', {mutual:true,state:undefined})
  source.diagnostics.set('U-6', {reason:'silent'})
  source.states.set('U-7', {mutual:true,state:undefined})
  source.diagnostics.set('U-1', {requestedAt:1000, receivedAt:2000})
  source.syncedAt.set('1', 3000)
  const view = debugListReply(owner,1,admin,source)
  assert.deepEqual(view.allowedMentions.parse, [])
  const embed = view.embeds[0].toJSON()
  assert.match(embed.description!, /登録 7人.*hold 3人/)
  assert.match(embed.description!, /SignalR 購読準備中/)
  assert.match(embed.description!, /SignalR 🟢 接続中 ・ 最終有効通知 <t:2:R>/)
  assert.match(embed.description!, /オンライン 1人.*オフライン 2人（推定 1人）/)
  assert.match(embed.description!, /相互フレンド未成立 1人.*同期停止中 0人/)
  const rows = embed.fields!
  assert.match(rows[0].name,/hold/)
  assert.match(rows[0].value,/切断後/)
  assert.match(rows[1].value,/初回応答なし/)
  assert.match(rows[2].value,/通知待ち/)
  assert.match(rows[3].name,/相互フレンド未成立/)
  assert.doesNotMatch(rows[3].value,/状態要求/)
  assert.match(rows[4].name,/オフライン（推定）/)
  assert.match(rows[4].value,/<t:800:R>.*未受信.*<t:1000:R>/)
  assert.match(rows[5].name,/オンライン/)
  assert.match(rows[5].value,/<@1>.*User1.*U-1/)
  assert.match(rows[5].value,/<t:1:R>.*<t:2:R>.*<t:3:R>/)
  assert.match(rows[6].name,/オフライン/)
  assert.doesNotMatch(rows[6].name,/推定/)
})

test('last valid event includes all pages, ignores withdrawn or non-mutual users and survives a disconnect', () => {
  const source = fixture(14)
  source.links[0].enabled = 0
  source.states.set('U-2',{mutual:false,state:undefined})
  source.states.set('U-3',{mutual:true,state:'offline'})
  source.diagnostics.set('U-1',{receivedAt:5000})
  source.diagnostics.set('U-2',{receivedAt:4000})
  source.diagnostics.set('U-3',{receivedAt:1000,inferred:true,reason:'saved'})
  source.diagnostics.set('U-9',{receivedAt:3000})
  const client = {...source.res,connectionState:()=> 'disconnected' as const}
  const embed = debugListReply(owner,1,admin,{...source,res:client}).embeds[0].toJSON()
  assert.match(embed.description!,/未接続 ・ 最終有効通知 <t:3:R>/)
  assert.match(embed.description!,/推定 1人/)
  assert.ok(!embed.fields!.some(field=>field.value.includes('U-9`')))
})

test('disabled and unchecked members do not disclose cached names or Resonite IDs', () => {
  const source = fixture(3)
  source.links[0].enabled = 0
  source.syncedAt.delete('2')
  source.syncedAt.set('3',0)
  source.res.contactName = () => { throw Error('unexpected name read') }
  const fields = debugListReply(owner,1,admin,source).embeds[0].toJSON().fields!
  assert.match(fields[0].value, /反映未確認/)
  assert.match(fields[1].value, /反映未確認/)
  assert.match(fields[2].name, /同期停止中/)
  assert.equal(fields[2].value, '<@1>')
  assert.doesNotMatch(JSON.stringify(fields),/U-|User/)
})

test('navigation and refresh are scoped to the original owner and command, and reread live data', () => {
  const source = fixture(12)
  const read = (page: number) => debugListReply(owner,page,admin,source)
  const first = read(1)
  const buttons = first.components[0].toJSON().components
  assert.deepEqual(buttons.map(b => b.disabled ?? false),[true,false,false])
  assert.deepEqual(buttons.map(b => {
    if (!('custom_id' in b)) throw Error('expected button')
    assert.equal(listDestination(b.custom_id,owner), undefined)
    assert.equal(listDestination(b.custom_id,'678','debug-list'), undefined)
    return listDestination(b.custom_id,owner,'debug-list')
  }),[1,1,2])
  assert.equal(listDestination('list:12345:next:2',owner,'debug-list'),undefined)
  assert.equal(listDestination('debug-list:12345:refresh:0',owner,'debug-list'),undefined)
  assert.equal(first.embeds[0].toJSON().fields!.length,10)
  const second = read(2)
  assert.equal(second.embeds[0].toJSON().description, first.embeds[0].toJSON().description)
  assert.equal(second.embeds[0].toJSON().fields!.length,2)
  assert.ok(second.components[0].toJSON().components[2].disabled)
  source.links.splice(1)
  source.states.set('U-1',{mutual:true,state:'offline'})
  const refreshed = read(2).embeds[0].toJSON()
  assert.match(refreshed.footer!.text,/1 \/ 1/)
  assert.match(refreshed.fields![0].name,/オフライン/)
  source.links.length = 0
  assert.match(read(1).embeds[0].toJSON().description!,/登録者はいません/)
})

test('two daily summaries, timestamps, long names and IDs fit the embed without injecting mentions', t => {
  const source = fixture(10)
  source.res.contactName = () => '<@123>\n' + '*'.repeat(300)
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let now = Date.now()
  t.mock.method(Date,'now',()=>now)
  const daily = dailyMetrics(db,()=>assert.fail())
  daily.count('outsidePoll')
  now += 86400000
  daily.count('duringPoll')
  for (const l of source.links) {
    l.res += 'a'.repeat(1000)
    source.diagnostics.set(l.res,{receivedAt:now,requestedAt:now})
  }
  const summary = () => daily.summary({waiting:100,longest:3600},now)
  const embed = debugListReply(owner,1,admin,{...source,summary}).embeds[0]
  assert.equal(embed.toJSON().description!.match(/有効通知 1件/g)?.length,2)
  assert.ok(embed.toJSON().footer?.text.includes('/debug member:@対象者'))
  assert.ok(embed.length <= 6000)
  for (const field of embed.toJSON().fields!) {
    assert.ok(field.value.length <= 1024)
    assert.doesNotMatch(field.value, /<@123>/)
    assert.equal(field.value.split('\n').length,2)
  }
})
