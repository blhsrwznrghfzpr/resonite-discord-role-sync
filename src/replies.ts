import { EmbedBuilder, escapeMarkdown, PermissionFlagsBits, type PermissionsBitField } from 'discord.js'
import type { Presence } from './resonite/index.ts'

const green = 0x269567
const gray = 0x687687
const blue = 0x5268dc
const amber = 0xd68a19

export function canDebug(permissions: Readonly<PermissionsBitField> | null) {
  return permissions?.has(PermissionFlagsBits.Administrator) === true
}

export function notice(message: string, color = amber) {
  return new EmbedBuilder().setTitle('Resonite ロール同期').setColor(color).setDescription(message)
}

export async function displayName(id: string, lookup: (id: string) => Promise<string>, known?: string) {
  try {
    const name = (known ?? await lookup(id)).trim()
    if (name && name !== id) return escapeMarkdown(name.slice(0,128)).replaceAll('<', '＜')
  } catch { /* A failed name lookup must not expose IDs or undo an operation. */ }
  return '名前を取得できません'
}

type Result = string | { res: string, message: string, username?: string }
export async function actionReply(result: Result, lookup: (id: string) => Promise<string>) {
  if (typeof result === 'string') return notice(result)
  const name = await displayName(result.res, lookup, result.username)
  return notice(result.message, blue).addFields({name:'ユーザー名', value:name})
}

export function statusReply(name: string, enabled: boolean, presence: Presence, syncedAt?: number) {
  if (!enabled) return notice('同期停止中', gray).addFields({name:'ユーザー名', value:name})
    .setFooter({text:'/enable で再開できます'})
  const { mutual, state } = presence
  const online = mutual && state === 'online'
  const offline = mutual && state === 'offline'
  const status = online ? '🟢 オンライン' : offline ? '⚫ オフライン' :
    mutual === false ? '承認待ち' : '確認中'
  return new EmbedBuilder().setTitle('Resonite ロール同期')
    .setColor(online ? green : offline ? gray : amber)
    .addFields(
      {name:'ユーザー名', value:name},
      {name:'ステータス', value:status, inline:true},
      {name:'ロール同期', value:'有効', inline:true},
      {name:'フレンド', value:mutual === undefined ? '確認中' : mutual ? '承認済み' : '未成立', inline:true},
      {name:'最終同期', value:syncedAt === undefined ? '未確認' : '<t:' + Math.floor(syncedAt / 1000) + ':R>'}
    ).setFooter({ text:'/disable で停止できます' })
}
