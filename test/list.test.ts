import test from 'node:test'
import assert from 'node:assert/strict'
import { listReply, listDestination } from '../src/list.ts'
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
  const message = (await listReply('987',1,all,client,checks)).embeds[0].toJSON()
  assert.equal(message.description, '🟢 オンライン 1人　⚫ オフライン 1人　🟡 未確認 1人\n\n🟢 Alice1（<@1>）\n⚫ Alice2（<@2>）\n🟡 Alice3（<@3>）')
  assert.match(message.footer!.text,/確認中/)
})

test('page boundaries and totals use only visible members', async () => {
  const all = () => Array.from({length:12},(_,i)=>link(i))
  const first = (await listReply('987',1,all,client,checks)).embeds[0].toJSON()
  const second = (await listReply('987',2,all,client,checks)).embeds[0].toJSON()
  assert.equal(first.footer!.text,"1 / 2 ページ")
  assert.equal(first.description!.split('\n').length,12)
  assert.equal(second.description!.split('\n').length,3)
  assert.equal(first.description!.split('\n')[0],second.description!.split('\n')[0])
  assert.deepEqual((await listReply("987",3,all,client,checks)).embeds[0].toJSON(),second)
})

test('no names on missing membership, disconnect, lookup failure or withdrawn consent', async () => {
  const all = () => [link(1)]
  const disconnected = {...client,getPresence:()=>({mutual:undefined,state:undefined})}
  const missing = {...client,contactName:()=>undefined}
  assert.match((await listReply('987',1,()=>[],client,checks)).embeds[0].toJSON().description!,/いません/)
  assert.match((await listReply('987',1,all,disconnected,checks)).embeds[0].toJSON().description!,/確認中/)
  assert.match((await listReply('987',1,all,client,new Map([['1',0]]))).embeds[0].toJSON().description!,/確認中/)
  assert.match((await listReply('987',1,all,missing,checks)).embeds[0].toJSON().description!,/名前を取得できません/)
  let enabled = 1
  const changing = {...missing,getUsername:async () => { enabled = 0; return 'Private' }}
  const response = await listReply('987',1,()=>[{...link(1),enabled}],changing,checks)
  assert.doesNotMatch(JSON.stringify(response.embeds[0].toJSON()),/Private|U-1/)
})

test('a changed Discord link during name lookup never displays a stale pair', async () => {
  let discord = '1'
  const changing = {...client, contactName:()=>undefined,
    getUsername:async () => { discord = '2'; return 'Alice' }}
  const reply = await listReply('987',1, () => [{...link(1),discord}], changing, checks)
  assert.match(reply.embeds[0].toJSON().description!, /Alice（<@2>）/)
  assert.doesNotMatch(JSON.stringify(reply.embeds[0].toJSON()), /<@1>/)
})

test('buttons navigate both ways, are owner-only and clamp after the roster shrinks', async () => {
  let count = 24
  const all = () => Array.from({length:count},(_,i) => link(i))
  const members = new Map(all().map(l => [l.discord, Date.now()]))
  async function buttons(page: number) {
    const view = await listReply('987',page,all,client,members)
    assert.deepEqual(view.allowedMentions.parse, [])
    const row = view.components[0].toJSON().components
    assert.deepEqual(row.map(b => 'label' in b ? b.label : undefined), ['前へ','次へ'])
    return row.map(b => {
      if (!('custom_id' in b)) throw Error('expected interactive button')
      assert.equal(listDestination(b.custom_id, '123'), undefined)
      return [listDestination(b.custom_id,'987'), b.disabled]
    })
  }
  assert.deepEqual(await buttons(1), [[1,true],[2,false]])
  assert.deepEqual(await buttons(2), [[1,false],[3,false]])
  assert.deepEqual(await buttons(3), [[2,false],[3,true]])
  count = 5
  assert.deepEqual(await buttons(3), [[1,true],[1,true]])
  count = 0
  assert.deepEqual(await buttons(1), [[1,true],[1,true]])
  assert.equal(listDestination('list:987:next:0','987'), undefined)
  assert.equal(listDestination('list:987:next:2x','987'), undefined)
})
