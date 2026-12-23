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
  return new EmbedBuilder().setColor(color).setDescription(message)
}

export async function displayName(id: string, lookup: (id: string) => Promise<string>, known?: string, fallback = '名前を取得できません') {
  try {
    const name = (known ?? await lookup(id)).trim()
    if (name && name !== id) return escapeMarkdown(name.slice(0,128)).replaceAll('<', '＜')
  } catch { /* A failed name lookup must not expose IDs or undo an operation. */ }
  return fallback
}

type Result = string | {
  res: string
  outcome: 'sent' | 'pending' | 'accepted' | 'mutual' | 'disabled'
  username?: string
  resumed?: boolean
}

export async function actionReply(result: Result, lookup: (id: string) => Promise<string>, botId: string) {
  if (typeof result === 'string') return notice(result)
  const needsApproval = result.outcome === 'pending' || result.outcome === 'sent'
  const [name, sender] = await Promise.all([
    displayName(result.res, lookup, result.username),
    needsApproval ? displayName(botId, lookup, undefined, '') : undefined
  ])
  let message = result.outcome === 'disabled' ? '同期を停止しました。' :
    result.resumed ? '同期を再開しました。' : '同期を有効にしました。'
  if (needsApproval) {
    message = sender ? 'Resonite で **' + sender + '** からのフレンド申請を承認してください。'
      : '申請元の名前を取得できません。後で /enable をお試しください。'
  }
  return notice(message, blue).addFields({name:'Resoniteユーザー', value:name})
}

export function debugAccount(name: string, id: string) {
  return [
    {name:'Resoniteユーザー', value:name, inline:true},
    {name:'ResoniteユーザーID', value:'`' + id + '`', inline:true}
  ]
}

export function statusReply(name: string, enabled: boolean, presence: Presence, syncedAt?: number) {
  if (!enabled) return new EmbedBuilder().setColor(gray)
    .addFields({name:'Resoniteユーザー', value:name}).setFooter({text:'/enable で再開できます'})
  const { mutual, state } = presence
  const online = mutual && state === 'online'
  const offline = mutual && state === 'offline'
  const status = online ? '🟢 オンライン' : offline ? '⚫ オフライン' :
    mutual === false ? '未取得' : '確認中'
  return new EmbedBuilder()
    .setColor(online ? green : offline ? gray : amber)
    .addFields(
      {name:'Resoniteユーザー', value:name},
      {name:'ステータス', value:status, inline:true},
      {name:'最終同期', inline:true, value:syncedAt === undefined ? '未確認' : '<t:' + Math.floor(syncedAt / 1000) + ':R>'}
    )
}
