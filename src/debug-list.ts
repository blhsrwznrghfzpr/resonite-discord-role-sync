import { EmbedBuilder, escapeMarkdown, userMention } from 'discord.js'
import { listPage, pageReply, recentlyChecked } from './list.ts'
import { target, type Link } from './policy.ts'
import { canDebug, notice } from './replies.ts'
import type { PresenceDiagnostics, ResoniteClient } from './resonite/index.ts'

type DebugSource = {
  all: () => Link[]
  res: Pick<ResoniteClient, 'getPresence' | 'getDiagnostics' | 'contactName'>
  unknown: ReadonlyMap<string, number>
  syncedAt: ReadonlyMap<string, number>
  memberChecks: ReadonlyMap<string, number>
}

const labels = {
  clear:'🔴 clear（解除判定）', hold:'🟡 hold（維持）', pending:'相互フレンド未成立',
  inferred:'⚫ オフライン（推定）', online:'🟢 オンライン', offline:'⚫ オフライン', disabled:'同期停止中'
}
type Diagnosis = keyof typeof labels
const order = { clear:0, hold:1, pending:2, inferred:3, online:4, offline:5, disabled:6 }

function time(ms: number | undefined, fallback: string) {
  return ms === undefined ? fallback : '<t:' + Math.floor(ms / 1000) + ':R>'
}

function reason(info: PresenceDiagnostics) {
  switch (info.reason) {
    case 'expired': return '保持期限切れ'
    case 'unsupported': return '未対応の状態'
    case 'disconnected': return '切断後の通知待ち'
    default: return '通知待ち'
  }
}

// Read the existing cache only. Opening the list must not start a hold timer or request a status.
function diagnosis(link: Link, source: DebugSource, now: number): Diagnosis {
  if (!link.enabled) return 'disabled'
  const presence = source.res.getPresence(link.res)
  if (presence.mutual === false) return 'pending'
  const expiry = source.unknown.get(link.discord)
  const goal = target(link, presence, expiry !== undefined && now >= expiry)
  if (goal === 'offline' && source.res.getDiagnostics(link.res).reason === 'inferredOffline') return 'inferred'
  return goal
}

function field(link: Link, state: Diagnosis, source: DebugSource, now: number) {
  const name = labels[state]
  const discord = userMention(link.discord)
  if (state === 'disabled') return { name, value:discord }

  const lines: string[] = [discord]
  if (!recentlyChecked(source.memberChecks.get(link.discord), now)) {
    lines[0] += ' ・ Discord 在籍未確認'
  } else {
    const cached = source.res.contactName(link.res)?.replace(/[\r\n]+/g, ' ').trim()
    const username = cached ? escapeMarkdown(cached.slice(0, 48)).replaceAll('<','＜') + ' ' : ''
    const id = link.res.length > 96 ? link.res.slice(0, 95) + '…' : link.res
    lines[0] += ' ・ ' + username + '`' + id + '`'
  }
  if (state !== 'pending') {
    const info = source.res.getDiagnostics(link.res)
    if (state === 'hold' || state === 'clear') {
      const expiry = source.unknown.get(link.discord)
      lines.push(reason(info) + (state === 'hold' && expiry !== undefined ? ' ・ 解除予定 ' + time(expiry, '') : ''))
    }
    lines.push('状態要求 ' + time(info.requestedAt, '未送信') +
      ' ｜ 有効通知 ' + time(info.receivedAt, '未受信') +
      ' ｜ 最終同期 ' + time(source.syncedAt.get(link.discord), '未確認'))
  }
  return { name, value:lines.join('\n') }
}

export function debugListReply(owner: string, page: number, permissions: Parameters<typeof canDebug>[0], source: DebugSource) {
  if (!canDebug(permissions)) {
    return { embeds:[notice('管理者のみ利用できます。')], components:[], allowedMentions:{parse:[]} }
  }
  const now = Date.now()
  const rows = source.all().map(link => ({link, state:diagnosis(link, source, now)}))
  rows.sort((a,b) => order[a.state] - order[b.state] || a.link.discord.localeCompare(b.link.discord))
  const { pages, current, visible } = listPage(rows, page)
  const totals = { clear:0, hold:0, pending:0, inferred:0, online:0, offline:0, disabled:0 }
  for (const row of rows) totals[row.state]++
  const summary = [
    '登録 ' + rows.length + '人　hold ' + totals.hold + '人　clear ' + totals.clear + '人',
    'オンライン ' + totals.online + '人　オフライン ' + (totals.offline + totals.inferred) + '人（推定 ' + totals.inferred + '人）',
    '相互フレンド未成立 ' + totals.pending + '人　同期停止中 ' + totals.disabled + '人'
  ]
  const embed = new EmbedBuilder().setColor(0x5268dc).setTitle('Resonite 同期診断一覧')
    .setDescription(rows.length ? summary.join('\n') : '登録者はいません。')
    .setFooter({text:current + ' / ' + pages + ' ページ ・ 詳細は /debug member:@対象者'})
    .setTimestamp(now)
  for (const { link, state } of visible) embed.addFields(field(link, state, source, now))
  return pageReply(embed, owner, current, pages, 'debug-list')
}
