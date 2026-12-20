import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ApplicationCommandOptionType, ApplicationCommandType } from 'discord.js'
import { commands } from '../src/commands.ts'
import { registrationHelp } from '../src/registration.ts'

test('three standalone slash commands, with a required U-ID only on /enable', () => {
  const definitions = commands.map(command => command.toJSON())
  assert.deepEqual(definitions.map(c => c.name).sort(), ['disable', 'enable', 'status'])
  for (const command of definitions) {
    assert.equal(command.type, ApplicationCommandType.ChatInput)
    const options = command.options?.map(o => [o.name, o.type, 'required' in o && o.required]) ?? []
    assert.deepEqual(options, command.name === 'enable' ? [['id', ApplicationCommandOptionType.String, true]] : [])
  }
  assert.match(registrationHelp, /\/enable id:U-/)
})
