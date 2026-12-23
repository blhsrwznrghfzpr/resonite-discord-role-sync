import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApplicationCommandType, PermissionsBitField, PermissionFlagsBits } from 'discord.js'
import { commands, registerCommands } from '../src/commands.ts'
import { canDebug, actionReply, debugAccount, displayName, statusReply } from '../src/replies.ts'

test('only administrators can register access to diagnostics and pass the runtime check', () => {
  const definitions = commands.map(c => c.toJSON())
  assert.deepEqual(definitions.map(c => c.name).sort(), ['debug','disable','enable','list','status'])
  for (const c of definitions) {
    assert.equal(c.type, ApplicationCommandType.ChatInput)
    const isList = c.name === 'list'
    assert.deepEqual(c.options?.map(o => o.name) ?? [],
      c.name === 'enable' ? ['username','id'] : c.name === 'debug' ? ['member'] : isList ? ['page'] : [])
    if (c.name === 'debug') assert.ok(!c.options![0].required)
    if (isList) {
      const page = c.options![0]
      assert.ok('min_value' in page && page.min_value === 1)
      assert.ok(!page.required)
    }
    if (c.name === 'debug') assert.equal(c.default_member_permissions, String(PermissionFlagsBits.Administrator))
    else assert.ok(c.default_member_permissions == null)
  }
  assert.equal(canDebug(null),false)
  assert.equal(canDebug(new PermissionsBitField(PermissionFlagsBits.ManageGuild)), false)
  assert.equal(canDebug(new PermissionsBitField(PermissionFlagsBits.Administrator)), true)
})

test('normal replies show a username and never fall back to the account ID', async () => {
  const res = 'U-secret'
  const failed = async () => { throw Error(res) }
  for (const lookup of [failed, async () => res, async () => 'Alice']) {
    const reply = await actionReply({res, outcome:'disabled'}, lookup, 'U-bot')
    assert.doesNotMatch(JSON.stringify(reply.toJSON()), /U-secret/)
  }
  assert.equal(await displayName(res,failed,'Alice'), 'Alice')
  assert.equal(await displayName(res,async () => 'Renamed'), 'Renamed')
})

test('status uses compact states and the last successful role check', () => {
  for (const [mutual,state,label] of [
    [true,'online','オンライン'], [true,'offline','オフライン'], [false,undefined,'未取得'],
    [undefined,undefined,'確認中'], [true,undefined,'確認中']
  ] as const) {
    const embed = statusReply('Alice',true,{mutual,state},4567000).toJSON()
    assert.equal(embed.title, undefined)
    assert.deepEqual(embed.fields?.map(f => f.name), ['Resoniteユーザー','ステータス','最終同期'])
    const message = JSON.stringify(embed)
    assert.ok(message.includes(label) && message.includes('Alice') && message.includes('<t:4567:R>'))
    assert.doesNotMatch(message,/hold|clear|状態要求|通知|U-/)
  }
  const stopped = statusReply('Alice',false,{mutual:true,state:'online'}).toJSON()
  assert.equal(stopped.description, undefined)
  assert.deepEqual(stopped.fields?.map(f => f.name), ['Resoniteユーザー'])
  assert.doesNotMatch(JSON.stringify(stopped), /オンライン/)
})

test('both pending and newly sent requests identify the sending account', async () => {
  for (const outcome of ['pending','sent'] as const) {
    const reply = await actionReply({res:'U-a',outcome}, async id => id === 'U-bot' ? 'Sender' : 'Alice', 'U-bot')
    const body = reply.toJSON()
    assert.equal(body.title, undefined)
    assert.equal(body.description, 'Resonite で **Sender** からのフレンド申請を承認してください。')
    assert.deepEqual(body.fields, [{name:'Resoniteユーザー',value:'Alice'}])
  }
})

test('failed sender lookup never substitutes an ID or the recipient', async () => {
  const reply = await actionReply({res:'U-a',username:'Alice',outcome:'sent'}, async () => { throw Error() }, 'U-bot')
  assert.match(reply.toJSON().description!, /申請元の名前/)
  assert.doesNotMatch(reply.toJSON().description!, /U-|Alice/)
})

test('diagnostics pair the Resonite name with its ID', () => {
  assert.deepEqual(debugAccount('Alice','U-123').map(f => [f.name,f.value]),
    [['Resoniteユーザー','Alice'],['ResoniteユーザーID','`U-123`']])
})

test('registers replacements before removing only retired slash commands', async () => {
  const actions: string[] = []
  const manager = {
    create: async (c: {name:string}) => actions.push(c.name),
    fetch: async () => [
      {type:ApplicationCommandType.ChatInput, name:'online', id:'old'},
      {type:ApplicationCommandType.ChatInput, name:'debug-list', id:'legacy-debug'},
      {type:ApplicationCommandType.User, name:'debug-list', id:'keep-debug'},
      {type:ApplicationCommandType.User, name:'online', id:'keep'},
      {type:ApplicationCommandType.ChatInput, name:'other', id:'other'}
    ],
    delete: async (id:string) => actions.push('delete:' + id)
  }
  await registerCommands(manager as unknown as Parameters<typeof registerCommands>[0])
  assert.deepEqual(actions, [...commands.map(c=>c.name), 'delete:old', 'delete:legacy-debug'])
})

test('enable allows both options to be omitted and keeps pending approval guidance', async () => {
  const enable = commands.find(c => c.name === 'enable')!.toJSON()
  assert.ok(enable.options?.every(option => !option.required))
  const lookup = async (id:string) => id === 'U-bot' ? 'Sender' : 'Alice'
  const result = {res:'U-a', resumed:true}
  const ok = await actionReply({...result, outcome:'mutual'},lookup,'U-bot')
  assert.equal(ok.toJSON().description,'同期を再開しました。')
  const pending = await actionReply({...result, outcome:'pending'},lookup,'U-bot')
  assert.match(pending.toJSON().description!, /Sender.*承認/)
})
