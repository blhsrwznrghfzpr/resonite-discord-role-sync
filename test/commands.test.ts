import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApplicationCommandType, PermissionsBitField, PermissionFlagsBits } from 'discord.js'
import { commands } from '../src/commands.ts'
import { canDebug, actionReply, displayName, statusReply } from '../src/replies.ts'

test('only administrators can register access to diagnostics and pass the runtime check', () => {
  const definitions = commands.map(c => c.toJSON())
  assert.deepEqual(definitions.map(c => c.name).sort(), ['debug','disable','enable','status'])
  for (const c of definitions) {
    assert.equal(c.type, ApplicationCommandType.ChatInput)
    assert.deepEqual(c.options?.map(o => o.name) ?? [],
      c.name === 'enable' ? ['username','id'] : c.name === 'debug' ? ['member'] : [])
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
    const reply = await actionReply({res, message:'同期を停止しました。'}, lookup)
    assert.doesNotMatch(JSON.stringify(reply.toJSON()), /U-secret/)
  }
  assert.equal(await displayName(res,failed,'Alice'), 'Alice')
  assert.equal(await displayName(res,async () => 'Renamed'), 'Renamed')
})

test('status uses compact states and the last successful role check', () => {
  for (const [mutual,state,label] of [
    [true,'online','オンライン'], [true,'offline','オフライン'], [false,undefined,'承認待ち'],
    [undefined,undefined,'確認中'], [true,undefined,'確認中']
  ] as const) {
    const message = JSON.stringify(statusReply('Alice',true,{mutual,state},4567000).toJSON())
    assert.ok(message.includes(label) && message.includes('Alice') && message.includes('<t:4567:R>'))
    assert.doesNotMatch(message,/hold|clear|状態要求|通知|U-/)
  }
  const stopped = statusReply('Alice',false,{mutual:true,state:'online'}).toJSON()
  assert.equal(stopped.description, '同期停止中')
  assert.doesNotMatch(JSON.stringify(stopped), /オンライン/)
})
