import test from 'node:test'
import assert from 'node:assert/strict'
import { Client, Collection, Events, PermissionsBitField, PermissionFlagsBits } from 'discord.js'
import { HubConnectionBuilder } from '@microsoft/signalr'

test('bot command and push path writes only the two roles with no member reads', async t => {
  Object.assign(process.env, {
    DATABASE_PATH:':memory:', DISCORD_BOT_TOKEN:'fake', RESONITE_USER_ID:'U-bot', RESONITE_SESSION_TOKEN:'fake'
  })
  let bot!: Client
  let emit!: (event:unknown)=>void
  let reads = 0, polls = 0
  const subscriptions: string[] = []
  const writes: string[] = []
  t.mock.timers.enable({apis:['setInterval','Date'],now:Date.parse('2026-01-01T00:00:00Z')})
  t.mock.method(Client.prototype,'login',async function(this:Client) { bot = this })
  t.mock.method(HubConnectionBuilder.prototype,'build',()=>({
    on(_key:string, fn:typeof emit) { emit = fn },
    onclose() {}, async start() {}, async stop() {},
    async invoke(method:string, id:string) {
      if (method === 'ListenOnContact') {
        subscriptions.push(id)
        return
      }
      assert.equal(method,'RequestStatus')
      polls++
    }
  }))
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit)=>{
    if (init.method === 'PATCH') return new Response(null,{status:204})
    reads++
    assert.ok(url.endsWith('/contacts'))
    return Response.json([{id:'U-a',contactUsername:'Alice',contactStatus:'Accepted',isAccepted:true}])
  })
  await import('../src/main.ts')
  t.mock.method(bot,'isReady',()=>true)
  t.mock.method(bot.rest,'put',async (route:string)=>{writes.push('+' + route)})
  t.mock.method(bot.rest,'delete',async (route:string)=>{writes.push('-' + route)})
  const cache = new Map()
  let onlineId = '333'
  const guild = {
    id:'111', available:true,
    commands:{async create(){},async fetch(){return new Map()}},
    roles:{cache,async fetch(){return cache}, async create({name}:{name:string}) {
      const role = {name,id:name.endsWith('Online')?onlineId:'444',editable:true,permissions:{bitfield:0n}}
      cache.set(role.id,role)
      return role
    }},
    channels:{cache:new Collection()}
  }
  bot.guilds.cache.set(guild.id,guild as unknown as import('discord.js').Guild)
  const dispatch = (event:string, value:unknown) => Reflect.apply(bot.emit,bot,[event,value])
  const settle = () => new Promise<void>(resolve=>setImmediate(resolve))
  async function tick() { t.mock.timers.tick(2000); await settle() }
  async function command(commandName:string,id?:string) {
    let replied = false
    let description = ''
    dispatch(Events.InteractionCreate,{
      guildId:guild.id, user:{id:'222'}, commandName,
      isButton:()=>false,isChatInputCommand:()=>true,
      memberPermissions:new PermissionsBitField(PermissionFlagsBits.Administrator),
      options:{getUser:()=>null,getInteger:()=>null,getString:(key:string)=>key==='id'?id??null:null},
      async deferReply(){},async editReply(msg:{embeds:{toJSON():{description?:string}}[]}){
        description = msg.embeds[0].toJSON().description ?? ''
        replied=true
      }
    })
    await settle()
    assert.ok(replied)
    return description
  }
  dispatch(Events.ClientReady,bot)
  await settle()
  await command('enable','U-a')
  await tick()
  assert.equal(polls,1)
  const prefix='/guilds/111/members/222/roles/'
  emit({userId:'U-a',onlineStatus:'Online'})
  await tick()
  assert.deepEqual(writes.splice(0),['-'+prefix+'444','+'+prefix+'333'])
  emit({userId:'U-a',onlineStatus:'Away'})
  await tick()
  assert.deepEqual(writes,[])
  // The initial contact read reserves the first 30 seconds. No extra status
  // requests are needed to apply either edge of a visibility change.
  assert.match(await command('debug'),/SignalR 購読 0\/1人/)
  for (let i=0; i<12; i++) await tick()
  assert.deepEqual(subscriptions,['U-a'])
  assert.match(await command('debug'),/SignalR 購読 1\/1人/)
  emit({userId:'U-a',onlineStatus:'Offline'})
  await tick()
  assert.deepEqual(writes.splice(0),['-'+prefix+'333','+'+prefix+'444'])
  emit({userId:'U-a',onlineStatus:'Online'})
  await tick()
  assert.deepEqual(writes.splice(0),['-'+prefix+'444','+'+prefix+'333'])
  emit({userId:'U-a',onlineStatus:'Offline'})
  emit({userId:'U-a',onlineStatus:'Online'})
  await tick()
  assert.deepEqual(writes,[])
  assert.equal(polls,1)
  const report = await command('debug')
  assert.match(report,/通知で変更 4 /)
  assert.match(report,/SignalR 🟢 接続中 ・ 最終有効通知 <t:1767225634:R>/)
  assert.match(report,/有効通知 6件（自発通知の推定 4 \/ 照会関連 2）/)
  assert.match(report,/照会応答（推定）あり 1 ・ なし 0 ・ 再接続 0回/)
  assert.match(report,/ロール書込成功（付与 3 \/ 解除 3）/)
  cache.delete('333')
  onlineId = '555'
  dispatch(Events.GuildRoleDelete,{guild,id:'333'})
  await tick()
  assert.deepEqual(writes.splice(0),['-'+prefix+'444','+'+prefix+'555'])
  const before = reads
  await command('status')
  await command('list')
  await command('disable')
  await tick()
  const disabled = await command('debug')
  assert.match(disabled,/SignalR 購読 0\/0人/)
  assert.match(disabled,/最終有効通知 未受信/)
  emit({userId:'U-a',onlineStatus:'Online'})
  await tick()
  assert.equal(reads,before)
  assert.deepEqual(writes.splice(0),['-'+prefix+'555','-'+prefix+'444'])
  await command('enable')
  await tick()
  assert.equal(polls,2)
  assert.equal(reads,1)
  for (let i=0; i<6; i++) {
    await command('disable')
    await tick()
    await command('enable')
    await tick()
  }
  assert.equal(polls,8)
  assert.equal(reads,1)
  const requests = reads
  const debug = await command('debug')
  assert.match(debug,/自動照会待ち/)
  assert.match(debug,/有効化 8/)
  assert.match(debug,/ロール書込成功（付与 4 \/ 解除 18）/)
  assert.ok(debug.includes('連絡先 '+requests+' / その他 2'))
  assert.deepEqual(subscriptions,['U-a'])
  assert.equal(reads,requests)
  assert.equal(polls,8)
  await bot.destroy()
})
