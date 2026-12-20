import { sessionKeeper } from './session.ts'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Client, Events, GatewayIntentBits, MessageFlags,
  SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js'
import { pino } from 'pino'
import { z } from 'zod'
import { changes, target, uid, type Link } from './policy.ts'
import { cloud } from './cloud.ts'
import { displayRoles, DisplayRoleError } from './roles.ts'
import { registrations, registrationHelp, disclosure } from './registration.ts'

const log = pino()
const snowflake = z.string().regex(/^\d{17,20}$/)
const cfg = z.object({
  DISCORD_BOT_TOKEN: z.string().min(1), DISCORD_GUILD_ID: snowflake,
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
function desired(link: Link) {
  const id = link.discord
  const expiry = unknown.get(id) ?? Date.now() + 300000
  const result = target(link, res.friends, res.states.get(link.res), Date.now() >= expiry)
  if (link.enabled && (!res.friends || (res.friends.has(link.res) && !res.states.has(link.res)))) {
    unknown.set(id, expiry)
  } else unknown.delete(id)
  return result
}

const command = new SlashCommandBuilder().setName('resonite-sync').setDescription('Resoniteの表示ロール')
  .addSubcommand(c => c.setName('enable').setDescription('自分のU-IDを登録して同期を有効化します。状態公開・監査ログ・フレンド申請または承認に同意します')
    .addStringOption(o => o.setName('id').setDescription('自分のResoniteユーザーID（U-から始まるID）').setRequired(true)))
  .addSubcommand(c => c.setName('status').setDescription('自分の登録と同期状態を確認'))
  .addSubcommand(c => c.setName('disable').setDescription('同期を解除して表示ロールを外す'))

async function handle(i: ChatInputCommandInteraction) {
  const action = i.options.getSubcommand()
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
  if (!i.isChatInputCommand() || i.guildId !== env.DISCORD_GUILD_ID || i.commandName !== command.name) return
  try {
    await i.deferReply({ flags: MessageFlags.Ephemeral })
    await i.editReply((dry ? '【検証中・ロール変更なし】' : '') + await handle(i))
  } catch { log.warn('Command failed') }
})
bot.on(Events.Error, () => log.warn('Discord connection error'))
let busy = false
let nextCheck = 0
async function reconcile() {
  if (busy || !bot.isReady() || (!dirty && Date.now() < nextCheck)) return
  busy = true
  dirty = false
  nextCheck = Date.now() + 60000
  try {
    const guild = await bot.guilds.fetch(env.DISCORD_GUILD_ID)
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

bot.once(Events.ClientReady, async client => {
  try {
    const guild = await client.guilds.fetch(env.DISCORD_GUILD_ID)
    await guild.commands.create(command)
    log.info({ dry }, 'Discord ready')
    const timer = setInterval(() => {
      void res.refresh(all().filter(l => l.enabled).map(l => l.res))
      void reconcile()
    }, 2000)
    async function shutdown() {
      clearInterval(timer)
      await res.stop()
      await client.destroy()
      process.exit(0)
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
  } catch { log.error('Discord initialization failed'); process.exit(1) }
})
bot.login(env.DISCORD_BOT_TOKEN).catch(() => { log.error('Discord login failed'); process.exit(1) })
