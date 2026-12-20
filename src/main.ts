import { sessionKeeper } from './session.ts'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Client, Events, GatewayIntentBits, MessageFlags,
  type ChatInputCommandInteraction, type Guild } from 'discord.js'
import { pino } from 'pino'
import { z } from 'zod'
import { changes, target, uid, type Link } from './policy.ts'
import { cloud } from './cloud.ts'
import { displayRoles, DisplayRoleError } from './roles.ts'
import { registrations, registrationHelp, disclosure } from './registration.ts'
import { guildSelector } from './guild.ts'
import { commands, registerCommands } from './commands.ts'

const log = pino()
const cfg = z.object({
  DISCORD_BOT_TOKEN: z.string().min(1),
  RESONITE_USER_ID: uid, RESONITE_SESSION_TOKEN: z.string().min(1).optional(),
  DRY_RUN: z.enum(['true','false']).default('true'),
  DATABASE_PATH: z.string().default('data/bot.sqlite')
}).safeParse(process.env)
if (!cfg.success) {
  log.error({ fields: cfg.error.issues.map(i => i.path) }, 'Check configuration')
  process.exit(1)
}
const env = cfg.data
const dry = env.DRY_RUN === 'true'
const db = new DatabaseSync(env.DATABASE_PATH)
const resolveRoles = displayRoles(db)
const bot = new Client({ intents: [GatewayIntentBits.Guilds] })
let dirty = true
const token = env.RESONITE_SESSION_TOKEN ?? readFileSync('data/token','utf8').trim()
const renew = sessionKeeper(env.RESONITE_USER_ID, token, log)
void renew()
setInterval(renew, 60000).unref()
const res = cloud(env.RESONITE_USER_ID, token, log, () => { dirty = true })
const unknown = new Map<string, number>()
const { get, all, enable, disable } = registrations(db, res.requestFriend, dry, previous => {
  if (previous) {
    res.states.delete(previous.res)
    unknown.delete(previous.discord)
  }
  dirty = true
})
const selectGuild = guildSelector(db, process.env.DISCORD_GUILD_ID)
let activeGuild: Guild | undefined

function desired(link: Link) {
  const id = link.discord
  const expiry = unknown.get(id) ?? Date.now() + 300000
  const result = target(link, res.friends, res.states.get(link.res), Date.now() >= expiry)
  if (link.enabled && (!res.friends || (res.friends.has(link.res) && !res.states.has(link.res)))) {
    unknown.set(id, expiry)
  } else unknown.delete(id)
  return result
}

async function handle(i: ChatInputCommandInteraction) {
  const action = i.commandName
  const id = i.user.id
  if (action === 'enable') return enable(id, i.options.getString('id', true))
  if (action === 'disable') return disable(id)
  if (action !== 'status') return registrationHelp
  const link = get(id)
  if (!link) return '未登録です。' + registrationHelp + '\n' + disclosure
  const status = res.friends && !res.friends.has(link.res) ? '相互フレンド待ち' : desired(link)
  return link.res + (link.enabled ? ' 同期有効 / ' + status : ' 同期停止中') + '。\n' + disclosure
}

bot.on(Events.InteractionCreate, async i => {
  if (!i.isChatInputCommand() || !activeGuild?.available || i.guildId !== activeGuild.id) return
  if (!commands.some(command => command.name === i.commandName)) return
  try {
    await i.deferReply({ flags: MessageFlags.Ephemeral })
    await i.editReply((dry ? '【検証中・ロール変更なし】' : '') + await handle(i))
  } catch { log.warn('Command failed') }
})
bot.on(Events.Error, () => log.warn('Discord connection error'))
let busy = false
let nextCheck = 0
async function reconcile(guild: Guild) {
  if (busy || !bot.isReady() || (!dirty && Date.now() < nextCheck)) return
  busy = true
  dirty = false
  nextCheck = Date.now() + 60000
  try {
    const ids = await resolveRoles({
      guildId: guild.id,
      roles: await guild.roles.fetch(),
      hasOverride: id => guild.channels.cache.some(c =>
        'permissionOverwrites' in c && c.permissionOverwrites.cache.has(id)),
      create: async options => {
        const role = await guild.roles.create(options)
        log.info({ name: options.name }, 'Created display role')
        return role
      }
    }, dry)
    if (!ids) {
      log.info('Dry run: display roles would be created before member sync')
      return
    }
    const { online, offline } = ids
    for (const link of all()) {
      try {
        const goal = desired(link)
        if (goal === 'hold') continue
        const member = await guild.members.fetch({user: link.discord, force: true})
        const plan = changes(goal, new Set(member.roles.cache.keys()), online, offline)
        if (dry) {
          if (plan.length) log.info({ goal, actions: plan.length }, 'Dry run')
          continue
        }
        for (const step of plan) {
          const latest = get(link.discord)
          if (!latest || latest.res !== link.res || desired(latest) !== goal) break
          if (step.add) await member.roles.add(step.id)
          else await member.roles.remove(step.id)
        }
      } catch { log.warn('Member sync failed; will retry') }
    }
  } catch (error) {
    if (error instanceof DisplayRoleError) log.error(error.message)
    else log.warn('Role check or creation failed. Check Manage Roles permission. Will retry.')
  }
  finally { busy = false }
}

bot.once(Events.ClientReady, client => {
  let waiting = ''
  let registering = false
  let retryAt = 0
  async function tick() {
    if (!client.isReady() || registering) return
    const guild = selectGuild(client.guilds.cache)
    if (typeof guild === 'string') {
      activeGuild = undefined
      if (waiting !== guild) log.info(guild)
      waiting = guild
      return
    }
    waiting = ''
    if (activeGuild !== guild) {
      if (Date.now() < retryAt) return
      registering = true
      try {
        await registerCommands(guild.commands)
        if (!guild.available || client.guilds.cache.get(guild.id) !== guild) return
        activeGuild = guild
        dirty = true
        log.info({ dry }, 'Discord ready')
      } catch {
        log.warn('Discord command registration failed. Retrying in 30 seconds.')
        retryAt = Date.now() + 30000
        return
      } finally { registering = false }
    }
    void res.refresh(all().filter(l => l.enabled).map(l => l.res))
    void reconcile(guild)
  }
  const timer = setInterval(tick, 2000)
  void tick()
  async function shutdown() {
    clearInterval(timer)
    await res.stop()
    await client.destroy()
    process.exit(0)
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
})
bot.login(env.DISCORD_BOT_TOKEN).catch(() => { log.error('Discord login failed'); process.exit(1) })
