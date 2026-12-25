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
  const writes: string[] = []
  t.mock.timers.enable({apis:['setInterval']})
  t.mock.method(Client.prototype,'login',async function(this:Client) { bot = this })
  t.mock.method(HubConnectionBuilder.prototype,'build',()=>({
    on(_key:string, fn:typeof emit) { emit = fn },
    onclose() {}, async start() {}, async stop() {},
    async invoke(method:string) {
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
  cache.delete('333')
  onlineId = '555'
  dispatch(Events.GuildRoleDelete,{guild,id:'333'})
  await tick()
  assert.deepEqual(writes.splice(0),['-'+prefix+'444','+'+prefix+'555'])
  const firstDebug = await command('debug')
  assert.match(firstDebug,/SignalR 有効通知 2件（自発通知の推定 1）・ 再接続 0回/)
  assert.match(firstDebug,/照会応答（推定）あり 1 ・ なし 0/)
  assert.match(firstDebug,/ロール書込成功（付与 2 \/ 解除 2）/)
  const before = reads
  await command('status')
  await command('list')
  await command('disable')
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
  assert.match(debug,/ロール書込成功（付与 2 \/ 解除 16）/)
  assert.ok(debug.includes('連絡先 '+requests+' / その他 1'))
  assert.equal(reads,requests)
  assert.equal(polls,8)
  await bot.destroy()
})
