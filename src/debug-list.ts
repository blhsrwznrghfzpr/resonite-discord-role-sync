import { EmbedBuilder, escapeMarkdown, userMention } from 'discord.js'
import { listPage, pageReply, deliveryConfirmed } from './list.ts'
import { target, type Link } from './policy.ts'
import { canDebug, notice } from './replies.ts'
import type { PresenceDiagnostics, ResoniteClient } from './resonite/index.ts'

type DebugSource = {
  summary?: (now:number) => string
  all: () => Link[]
  res: Pick<ResoniteClient, 'getPresence' | 'getDiagnostics' | 'contactName' | 'subscriptionStatus' | 'connectionState'>
  syncedAt: ReadonlyMap<string, number>
}

const labels = {
  hold:'🟡 hold（維持）', pending:'相互フレンド未成立',
  inferred:'⚫ オフライン（推定）', online:'🟢 オンライン', offline:'⚫ オフライン', disabled:'同期停止中'
}
type Diagnosis = keyof typeof labels
const order = { hold:1, pending:2, inferred:3, online:4, offline:5, disabled:6 }

function time(ms: number | undefined, fallback: string) {
  return ms === undefined ? fallback : '<t:' + Math.floor(ms / 1000) + ':R>'
}

function reason(info: PresenceDiagnostics) {
  switch (info.reason) {
    case 'silent': return '初回応答なし'
    case 'unsupported': return '未対応の状態'
    case 'disconnected': return '切断後の通知待ち'
    default: return '通知待ち'
  }
}

// Read the existing cache only. Opening the list must not request a status.
function diagnosis(link: Link, source: DebugSource): Diagnosis {
  if (!link.enabled) return 'disabled'
  const presence = source.res.getPresence(link.res)
  if (presence.mutual === false) return 'pending'
  const goal = target(link, presence)
  if (goal === 'offline') {
    const info = source.res.getDiagnostics(link.res)
    if (info.inferred || info.reason === 'inferredOffline') return 'inferred'
  }
  return goal === 'clear' ? 'pending' : goal
}

function field(link: Link, state: Diagnosis, source: DebugSource, now: number) {
  const name = labels[state]
  const discord = userMention(link.discord)
  if (state === 'disabled') return { name, value:discord }

  const lines: string[] = [discord]
  if (!deliveryConfirmed(source.syncedAt.get(link.discord), now)) {
    lines[0] += ' ・ ロール反映未確認'
  } else {
    const cached = source.res.contactName(link.res)?.replace(/[\r\n]+/g, ' ').trim()
    const username = cached ? escapeMarkdown(cached.slice(0, 48)).replaceAll('<','＜') + ' ' : ''
    const id = link.res.length > 96 ? link.res.slice(0, 95) + '…' : link.res
    lines[0] += ' ・ ' + username + '`' + id + '`'
  }
  if (state !== 'pending') {
    const info = source.res.getDiagnostics(link.res)
    if (state === 'hold') {
      lines.push(reason(info))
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
  const rows = source.all().map(link => ({link, state:diagnosis(link, source)}))
  rows.sort((a,b) => order[a.state] - order[b.state] || a.link.discord.localeCompare(b.link.discord))
  const { pages, current, visible } = listPage(rows, page)
  const totals = { hold:0, pending:0, inferred:0, online:0, offline:0, disabled:0 }
  let lastNotice: number | undefined
  for (const {link, state} of rows) {
    totals[state]++
    if (state === 'disabled' || state === 'pending') continue
    const at = source.res.getDiagnostics(link.res).receivedAt
    if (at !== undefined && (lastNotice === undefined || at > lastNotice)) lastNotice = at
  }
  const connection = {connected:'🟢 接続中', connecting:'🟡 接続処理中', disconnected:'⚪ 未接続'}[source.res.connectionState()]
  const subscriptions = source.res.subscriptionStatus()
  const summary = rows.length ? [
    '登録 ' + rows.length + '人　hold ' + totals.hold + '人',
    'オンライン ' + totals.online + '人　オフライン ' + (totals.offline + totals.inferred) + '人（推定 ' + totals.inferred + '人）',
    '相互フレンド未成立 ' + totals.pending + '人　同期停止中 ' + totals.disabled + '人'
  ] : ['登録者はいません。']
  summary.push('SignalR ' + connection + ' ・ 最終有効通知 ' + time(lastNotice,'未受信'),
    subscriptions
      ? 'SignalR 購読 ' + subscriptions.active + '/' + subscriptions.total + '人 ・ 再試行待ち ' + subscriptions.failed + '人'
      : 'SignalR 購読準備中'
  )
  const embed = new EmbedBuilder().setColor(0x5268dc).setTitle('Resonite 同期診断一覧')
    .setDescription([summary.join('\n'), source.summary?.(now)].filter(Boolean).join('\n\n'))
    .setFooter({text:current + ' / ' + pages + ' ページ ・ 詳細は /debug member:@対象者'})
    .setTimestamp(now)
  for (const { link, state } of visible) embed.addFields(field(link, state, source, now))
  return pageReply(embed, owner, current, pages, 'debug-list')
}
