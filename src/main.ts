import { presenceStore } from './presence-store.ts'
import { listDestination, listReply, type ListKind } from './list.ts'
import { debugListReply } from './debug-list.ts'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Client, Events, GatewayIntentBits, MessageFlags,
  type ButtonInteraction, type ChatInputCommandInteraction, type Guild } from 'discord.js'
import { pino } from 'pino'
import { z } from 'zod'
import { changes, target, type Link } from './policy.ts'
import { createResoniteClient, uid } from './resonite/index.ts'
import { displayRoles, DisplayRoleError } from './roles.ts'
import { canDebug, debugAccount, notice, displayName, actionReply, statusReply } from './replies.ts'
import { registrations } from './registration.ts'
import { guildSelector } from './guild.ts'
import { commands, registerCommands } from './commands.ts'
import { statusText } from './status.ts'

const log = pino()
const cfg = z.object({
  DISCORD_BOT_TOKEN: z.string().min(1),
  RESONITE_USER_ID: uid, RESONITE_SESSION_TOKEN: z.string().min(1).optional(),
  DATABASE_PATH: z.string().default('data/bot.sqlite')
}).safeParse(process.env)
if (!cfg.success) {
  log.error({ fields: cfg.error.issues.map(i => i.path) }, 'Check configuration')
  process.exit(1)
}
const env = cfg.data
const db = new DatabaseSync(env.DATABASE_PATH)
const resolveRoles = displayRoles(db)
const bot = new Client({ intents: [GatewayIntentBits.Guilds] })
let dirty = true
const token = env.RESONITE_SESSION_TOKEN ?? readFileSync('data/token','utf8').trim()
const res = createResoniteClient({
  userId: env.RESONITE_USER_ID, token, log, history: presenceStore(db), onChange: () => { dirty = true }
})
const memberChecks = new Map<string, number>()
const syncedAt = new Map<string, number>()
const unknown = new Map<string, number>()
// Only log aggregate counts. Individual timestamps stay in memory for /debug.
const metricsTimer = setInterval(() => {
  const metrics = res.takeMetrics()
  if (!metrics.watched && !metrics.sent && !metrics.valid) return
  const now = Date.now()
  let clear = 0
  for (const expiry of unknown.values()) if (now >= expiry) clear++
  log.info({ ...metrics, hold: unknown.size - clear, clear }, 'Presence diagnostics')
}, 60000).unref()
const { get, all, enable, disable } = registrations(db, res.requestFriend, previous => {
  if (previous) {
    res.forget(previous.res)
    unknown.delete(previous.discord)
    syncedAt.delete(previous.discord)
    memberChecks.delete(previous.discord)
  }
  dirty = true
})
const selectGuild = guildSelector(db)
let activeGuild: Guild | undefined

function desired(link: Link) {
  const id = link.discord
  const expiry = unknown.get(id) ?? Date.now() + 300000
  const presence = res.getPresence(link.res)
  const result = target(link, presence, Date.now() >= expiry)
  if (link.enabled && presence.mutual !== false && !presence.state) {
    unknown.set(id, expiry)
  } else unknown.delete(id)
  return result
}

async function handle(i: ChatInputCommandInteraction) {
  const action = i.commandName
  const id = i.user.id
  if (action === 'enable') {
    const result = await enable(id, i.options.getString('id'), i.options.getString('username'))
    return actionReply(result, res.getUsername, env.RESONITE_USER_ID)
  }
  if (action === 'disable') return actionReply(disable(id), res.getUsername, env.RESONITE_USER_ID)
  if (action === 'debug') {
    if (!canDebug(i.memberPermissions)) return notice('管理者のみ利用できます。')
    const member = i.options.getUser('member', true)
    const link = get(member.id)
    const debug = notice('未登録です。', 0x5268dc).setTitle('Resonite 同期診断')
      .addFields({ name:'Discord', value:member.username })
    if (!link) return debug
    debug.addFields(debugAccount(await displayName(link.res, res.getUsername), link.res))
    if (!link.enabled) return debug.setDescription('同期停止中')
    if (res.getPresence(link.res).mutual === false) return debug.setDescription('相互フレンド未成立')
    return debug.setDescription(statusText(desired(link), res.getDiagnostics(link.res), unknown.get(member.id)))
  }
  const link = get(id)
  if (!link) return notice('未登録です。/enable で登録できます。')
  const name = await displayName(link.res, res.getUsername)
  return statusReply(name, !!link.enabled, res.getPresence(link.res), syncedAt.get(id))
}

function renderList(i: ButtonInteraction | ChatInputCommandInteraction, kind: ListKind, page: number) {
  if (kind === 'debug-list') {
    return debugListReply(i.user.id, page, i.memberPermissions, { all, res, unknown, syncedAt, memberChecks })
  }
  return listReply(i.user.id, page, all, res, memberChecks)
}

bot.on(Events.InteractionCreate, async i => {
  if (!activeGuild?.available || i.guildId !== activeGuild.id) return
  if (i.isButton()) {
    const kind = i.customId.split(':', 1)[0]
    if (kind !== 'list' && kind !== 'debug-list') return
    const page = listDestination(i.customId, i.user.id, kind)
    try {
      if (!page) {
        await i.reply({content:'このボタンは利用できません。', flags:MessageFlags.Ephemeral})
        return
      }
      await i.deferUpdate()
      await i.editReply(await renderList(i, kind, page))
    } catch {
      log.warn('List pagination failed')
      if (i.deferred) await i.followUp({
        content:'一覧を更新できませんでした。もう一度お試しください。', flags:MessageFlags.Ephemeral
      }).catch(() => {})
    }
    return
  }
  if (!i.isChatInputCommand()) return
  if (!commands.some(command => command.name === i.commandName)) return
  try {
    await i.deferReply({ flags: MessageFlags.Ephemeral })
    if (i.commandName === 'debug' && !i.options.getUser('member')) {
      await i.editReply(await renderList(i, 'debug-list', 1))
      return
    }
    if (i.commandName === 'list') {
      const page = i.options.getInteger('page') ?? 1
      await i.editReply(await renderList(i, i.commandName, page))
      return
    }
    await i.editReply({ embeds:[await handle(i)], allowedMentions:{parse:[]} })
  } catch {
    log.warn('Command failed')
    if (i.deferred && !i.replied) await i.editReply({
      embeds:[notice('処理結果を確認できません。/status をお試しください。')]
    }).catch(() => {})
  }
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
    })
    const { online, offline } = ids
    members: for (const link of all()) {
      try {
        const goal = desired(link)
        if (goal === 'hold' && !res.getPresence(link.res).mutual) continue
        const member = await guild.members.fetch({user: link.discord, force: true})
        if (link.enabled && get(link.discord)?.res === link.res) memberChecks.set(link.discord, Date.now())
        if (goal === 'hold') continue
        const plan = changes(goal, new Set(member.roles.cache.keys()), online, offline)
        for (const step of plan) {
          const latest = get(link.discord)
          if (!latest || latest.res !== link.res || desired(latest) !== goal) continue members
          if (step.add) await member.roles.add(step.id)
          else await member.roles.remove(step.id)
        }
        const current = get(link.discord)
        if ((goal === 'online' || goal === 'offline') && current?.res === link.res && desired(current) === goal) {
          syncedAt.set(link.discord, Date.now())
        }
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 10007) memberChecks.delete(link.discord)
        log.warn('Member sync failed; will retry')
      }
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
  let lastTick = Date.now()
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
        log.info('Discord ready')
      } catch {
        log.warn('Discord command registration failed. Retrying in 30 seconds.')
        retryAt = Date.now() + 30000
        return
      } finally { registering = false }
    }
    const now = Date.now()
    if (now - lastTick > 30000) res.interrupt()
    lastTick = now
    void res.refresh(all().filter(l => l.enabled).map(l => l.res))
    void reconcile(guild)
  }
  const timer = setInterval(tick, 2000)
  void tick()
  async function shutdown() {
    clearInterval(timer)
    clearInterval(metricsTimer)
    await res.stop()
    await client.destroy()
    process.exit(0)
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
})
bot.login(env.DISCORD_BOT_TOKEN).catch(() => { log.error('Discord login failed'); process.exit(1) })
