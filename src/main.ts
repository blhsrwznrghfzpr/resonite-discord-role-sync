import { sessionKeeper } from './session.ts'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { Client, Events, GatewayIntentBits, MessageFlags, PermissionFlagsBits,
  SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js'
import { pino } from 'pino'
import { z } from 'zod'
import { changes, target, uid, type Link } from './policy.ts'
import { cloud } from './cloud.ts'

const log = pino()
const snowflake = z.string().regex(/^\d{17,20}$/)
const cfg = z.object({
  DISCORD_BOT_TOKEN: z.string().min(1), DISCORD_GUILD_ID: snowflake,
  DISCORD_ONLINE_ROLE_ID: snowflake, DISCORD_OFFLINE_ROLE_ID: snowflake,
  RESONITE_USER_ID: uid, RESONITE_SESSION_TOKEN: z.string().min(1).optional(),
  DRY_RUN: z.enum(['true','false']).default('true'),
  DATABASE_PATH: z.string().default('data/bot.sqlite')
}).safeParse(process.env)
if (!cfg.success) {
  log.error({ fields: cfg.error.issues.map(i => i.path) }, 'Check configuration')
  process.exit(1)
}
const env = cfg.data
const online = env.DISCORD_ONLINE_ROLE_ID
const offline = env.DISCORD_OFFLINE_ROLE_ID
const dry = env.DRY_RUN === 'true'
if (new Set([online, offline, env.DISCORD_GUILD_ID]).size !== 3) throw Error('Distinct role IDs required')
const db = new DatabaseSync(env.DATABASE_PATH)
db.exec('CREATE TABLE IF NOT EXISTS links(discord TEXT PRIMARY KEY, res TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL DEFAULT 0)')
const all = () => db.prepare('SELECT * FROM links').all() as Link[]
const get = (id: string) => db.prepare('SELECT * FROM links WHERE discord=?').get(id) as Link | undefined
const bot = new Client({ intents: [GatewayIntentBits.Guilds] })
let dirty = true
const token = env.RESONITE_SESSION_TOKEN ?? readFileSync('data/token','utf8').trim()
const renew = sessionKeeper(env.RESONITE_USER_ID, token, log)
void renew()
setInterval(renew, 60000).unref()
const res = cloud(env.RESONITE_USER_ID, token, log, () => { dirty = true })
const unknown = new Map<string, number>()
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
  .addSubcommand(c => c.setName('link').setDescription('管理者が本人確認済みのIDを仮登録')
    .addUserOption(o => o.setName('member').setDescription('Discordメンバー').setRequired(true))
    .addStringOption(o => o.setName('id').setDescription('ResoniteのU-ID').setRequired(true)))
  .addSubcommand(c => c.setName('status').setDescription('自分の登録と同期状態を確認'))
  .addSubcommand(c => c.setName('enable').setDescription('状態公開・監査ログに同意し、フレンド申請または承認を行い同期')
    .addStringOption(o => o.setName('id').setDescription('本人のResonite U-IDを確認入力').setRequired(true)))
  .addSubcommand(c => c.setName('disable').setDescription('同期を解除して表示ロールを外す'))

const enabling = new Map<string, symbol>()
async function handle(i: ChatInputCommandInteraction) {
  const action = i.options.getSubcommand()
  const id = i.user.id
  if (action === 'link') {
    if (!i.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return 'サーバー管理権限が必要です。'
    const user = i.options.getUser('member', true)
    const value = i.options.getString('id', true)
    if (user.bot || !uid.safeParse(value).success) return '対象者とU-IDを確認してください。'
    const inserted = db.prepare('INSERT OR IGNORE INTO links(discord,res) VALUES(?,?)').run(user.id,value)
    return inserted.changes ? '仮登録しました。本人が status で確認し enable で同意してください。' : '登録済みのIDです。'
  }
  const link = get(id)
  if (!link) return '未登録です。管理者に本人確認と登録を依頼してください。'
  if (action === 'status') return link.res + (link.enabled ? ' 同期有効 / ' + (res.friends && !res.friends.has(link.res) ? '相互フレンド待ち' : desired(link)) : ' 同期停止中') +
    '。有効化すると状態がサーバー内で公開され、変更は監査ログに残る場合があります。'
  if (action === 'enable') {
    if (i.options.getString('id', true) !== link.res) return '登録先が異なります。管理者に確認してください。'
    if (enabling.has(id)) return '有効化を処理中です。'
    const attempt = Symbol()
    enabling.set(id, attempt)
    try {
      const result = await res.requestFriend(link.res, dry, () => enabling.get(id) === attempt)
      if (enabling.get(id) !== attempt || result === 'cancelled') return '有効化を取り消しました。'
      if (result === 'preview') return '本番ではフレンド申請または承認を行います。本番で再度 enable を実行してください。'
      if (result === 'blocked') return '申請できない関係です。登録IDとフレンド設定を確認してください。'
      if (result === 'busy' || result === 'cooldown') return '申請を確認中です。1分後に再度お試しください。'
      if (result === 'unknown') return '申請結果を確認できません。同期設定は変更していません。1分後に再度 enable を実行してください。'
      db.prepare('UPDATE links SET enabled=1 WHERE discord=?').run(id)
      dirty = true
      if (result === 'pending') return '申請済みです。Resoniteで承認すると同期が始まります。'
      if (result === 'sent') return 'フレンド申請を送りました。Resoniteで承認すると同期が始まります。'
      return link.res + ' の同期を有効化しました。相互フレンド確認後に反映します。'
    } finally { if (enabling.get(id) === attempt) enabling.delete(id) }
  }
  if (action === 'disable') {
    enabling.delete(id)
    db.prepare('UPDATE links SET enabled=0 WHERE discord=?').run(id)
    res.states.delete(link.res)
    dirty = true
    return '同期を停止しました。表示ロールの解除は次の同期処理で行います。'
  }
  return '未対応の操作です。'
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
    const roles = await guild.roles.fetch()
    for (const id of [online, offline]) {
      const role = roles.get(id)
      if (!role?.editable || role.permissions.bitfield !== 0n ||
          guild.channels.cache.some(c => 'permissionOverwrites' in c && c.permissionOverwrites.cache.has(id))) {
        log.error('Use editable display roles without permissions or channel overrides')
        return
      }
    }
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
          if (!latest || desired(latest) !== goal) break
          if (step.add) await member.roles.add(step.id)
          else await member.roles.remove(step.id)
        }
      } catch { log.warn('Member sync failed; will retry') }
    }
  } catch { log.warn('Role check failed; will retry') }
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
