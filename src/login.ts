import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { createSession, uid } from './resonite/index.ts'

if (!process.stdin.isTTY) throw Error('Interactive terminal required')
const rl = createInterface({ input: process.stdin, terminal: true,
  output: new Writable({ write(_chunk, _encoding, done) { done() } }) })
async function hidden(label: string) {
  process.stdout.write(label)
  const value = await rl.question('')
  process.stdout.write('\n')
  return value
}
try {
  const userId = uid.parse(process.env.RESONITE_USER_ID)
  const username = await hidden('Resonite username (hidden): ')
  const password = await hidden('Password (hidden): ')
  const totp = await hidden('TOTP (blank if disabled): ')
  const path = 'data/machine'
  if (!existsSync(path)) writeFileSync(path, randomUUID(), {flag:'wx', mode:0o600})
  const secretMachineId = readFileSync(path,'utf8').trim()
  const token = await createSession({ userId, username, password, totp, secretMachineId })
  writeFileSync('data/token.new',token,{mode:0o600})
  renameSync('data/token.new','data/token')
  console.log('Session saved. Restart the bot to use it.')
} catch {
  console.error('Login failed. Check user ID, credentials, TOTP, network and data permissions.')
  process.exitCode = 1
} finally { rl.close() }
