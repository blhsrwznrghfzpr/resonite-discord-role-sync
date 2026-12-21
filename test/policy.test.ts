import test from 'node:test'
import assert from 'node:assert/strict'
import { target, changes } from '../src/policy.ts'
import { classify } from '../src/resonite/presence.ts'
import { mutualFriends } from '../src/resonite/contacts.ts'
import { contactList, notice } from '../src/resonite/types.ts'

const link = { discord: '1', res: 'U-a', enabled: 1 }
test('only mutual contacts', () => {
  assert.deepEqual(mutualFriends(contactList.parse([
    { id:'U-a', contactStatus:'Accepted', isAccepted:true },
    { id:'U-b', contactStatus:'Requested', isAccepted:true },
    { id:'U-c', contactStatus:'Accepted', isAccepted:false }
  ])), new Set(['U-a']))
  assert.throws(() => contactList.parse([{id:'U-x'}]))
})
test('presence classification and minimal payload', () => {
  for (const v of ['Busy','Away','Sociable','Online']) assert.equal(classify(v),'online')
  for (const v of ['Invisible','Offline']) assert.equal(classify(v),'offline')
  assert.equal(classify('unknown'), undefined)
  assert.deepEqual(notice.parse({ userId:'U-a',onlineStatus:'Busy',sessions:['private'] }),
    { userId:'U-a',onlineStatus:'Busy' })
})
test('withdrawal and friendship loss override cached presence', () => {
  assert.equal(target({...link, enabled:0}, {mutual:true,state:'online'},false),'clear')
  assert.equal(target(link, {mutual:false,state:'online'},false),'clear')
  assert.equal(target(link, {mutual:true,state:'online'},false),'online')
})
test('disconnection holds then clears, never infers offline', () => {
  assert.equal(target(link,{mutual:undefined,state:'online'},false),'hold')
  assert.equal(target(link,{mutual:true,state:undefined},false),'hold')
  assert.equal(target(link,{mutual:undefined,state:undefined},true),'clear')
})
test('only touch display roles, remove before adding, repeat safely', () => {
  const roles = new Set(['other','off'])
  assert.deepEqual(changes('online',roles,'on','off'),[{id:'off',add:false},{id:'on',add:true}])
  assert.deepEqual(changes('offline',roles,'on','off'),[])
  assert.deepEqual(changes('hold',roles,'on','off'),[])
  assert.deepEqual(changes('clear',roles,'on','off'),[{id:'off',add:false}])
})
