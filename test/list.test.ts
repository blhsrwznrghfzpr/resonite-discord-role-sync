import test from 'node:test'
import assert from 'node:assert/strict'
import { listReply } from '../src/list.ts'
import type { Presence } from '../src/resonite/index.ts'

const link = (n: number) => ({discord:String(n),res:'U-' + n,enabled:1})
const client = {
  contactName: (id: string) => 'Alice' + id.slice(2),
  getUsername: async () => { throw Error('unavailable') },
  getPresence: (id: string): Presence => ({
    mutual:id !== 'U-4', state:id === 'U-1' ? 'online' : id === 'U-2' ? 'offline' : undefined
  })
}
const checks = new Map(Array.from({length:15}, (_,i) => [String(i),Date.now()] as const))

test('lists eligible members by status, with paired Discord mentions and without disabled, missing and pending users', async () => {
  const all = () => [link(3),link(2),link(1),link(4),{...link(5),enabled:0},link(20)]
  const message = (await listReply(1,all,client,checks)).toJSON()
  assert.equal(message.description, '🟢 オンライン 1人　⚫ オフライン 1人　🟡 未確認 1人\n\n🟢 Alice1（<@1>）\n⚫ Alice2（<@2>）\n🟡 Alice3（<@3>）')
  assert.match(message.footer!.text,/確認中/)
})

test('page boundaries and totals use only visible members', async () => {
  const all = () => Array.from({length:12},(_,i)=>link(i))
  const first = (await listReply(1,all,client,checks)).toJSON()
  const second = (await listReply(2,all,client,checks)).toJSON()
  assert.match(first.footer!.text,/\/list page:2/)
  assert.equal(first.description!.split('\n').length,12)
  assert.equal(second.description!.split('\n').length,3)
  assert.equal(first.description!.split('\n')[0],second.description!.split('\n')[0])
  assert.match((await listReply(3,all,client,checks)).toJSON().description!,/全2ページ/)
})

test('no names on missing membership, disconnect, lookup failure or withdrawn consent', async () => {
  const all = () => [link(1)]
  const disconnected = {...client,getPresence:()=>({mutual:undefined,state:undefined})}
  const missing = {...client,contactName:()=>undefined}
  assert.match((await listReply(1,()=>[],client,checks)).toJSON().description!,/いません/)
  assert.match((await listReply(1,all,disconnected,checks)).toJSON().description!,/確認中/)
  assert.match((await listReply(1,all,client,new Map([['1',0]]))).toJSON().description!,/確認中/)
  assert.match((await listReply(1,all,missing,checks)).toJSON().description!,/名前を取得できません/)
  let enabled = 1
  const changing = {...missing,getUsername:async () => { enabled = 0; return 'Private' }}
  const response = await listReply(1,()=>[{...link(1),enabled}],changing,checks)
  assert.doesNotMatch(JSON.stringify(response.toJSON()),/Private|U-1/)
})

test('a changed Discord link during name lookup never displays a stale pair', async () => {
  let discord = '1'
  const changing = {...client, contactName:()=>undefined,
    getUsername:async () => { discord = '2'; return 'Alice' }}
  const reply = await listReply(1, () => [{...link(1),discord}], changing, checks)
  assert.match(reply.toJSON().description!, /\/list/)
  assert.doesNotMatch(JSON.stringify(reply.toJSON()), /Alice|<@/)
})
