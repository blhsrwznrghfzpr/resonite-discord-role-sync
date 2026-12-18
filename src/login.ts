import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { z } from 'zod'
import { uid } from './policy.ts'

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
  const username = await hidden('Resonite username (hidden): ')
  const password = await hidden('Password (hidden): ')
  const totp = await hidden('TOTP (blank if disabled): ')
  const path = 'data/machine'
  if (!existsSync(path)) writeFileSync(path, randomUUID(), {flag:'wx', mode:0o600})
  const secretMachineId = readFileSync(path,'utf8').trim()
  const response = await fetch('https://api.resonite.com/userSessions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type':'application/json', UID:createHash('sha256').update(secretMachineId).digest('hex'),
      ...(totp ? {TOTP:totp} : {}) },
    body: JSON.stringify({username,authentication:{$type:'password',password},secretMachineId,rememberMe:true})
  })
  if (!response.ok) throw Error('login failed')
  const {entity} = z.object({entity:z.object({userId:uid,token:z.string().min(1)})}).parse(await response.json())
  if (entity.userId !== process.env.RESONITE_USER_ID) throw Error('wrong user')
  writeFileSync('data/token.new',entity.token,{mode:0o600})
  renameSync('data/token.new','data/token')
  console.log('Session saved. Restart the bot to use it.')
} catch {
  console.error('Login failed. Check user ID, credentials, TOTP, network and data permissions.')
  process.exitCode = 1
} finally { rl.close() }
