import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, userMention } from 'discord.js'
import type { Link } from './policy.ts'
import type { ResoniteClient } from './resonite/index.ts'
import { displayName, notice } from './replies.ts'

export type ListKind = 'list' | 'debug-list'
const size = 10
const labels = { online:'🟢 オンライン', offline:'⚫ オフライン', unknown:'🟡 未確認' }
const order = { online:0, offline:1, unknown:2 }

export function deliveryConfirmed(checked: number | undefined, now: number) {
  return checked !== undefined && checked > 0 && checked <= now
}

export function listDestination(customId: string, owner: string, kind: ListKind = 'list') {
  const match = /^(list|debug-list):(\d+):(prev|next|refresh):([1-9]\d*)$/.exec(customId)
  if (!match || match[1] !== kind || match[2] !== owner) return
  if (kind === 'list' && match[3] === 'refresh') return
  const page = Number(match[4])
  if (Number.isSafeInteger(page)) return page
}

export function pageReply(embed: EmbedBuilder, owner: string, page = 1, pages = 1, kind: ListKind = 'list') {
  const prefix = kind + ':' + owner + ':'
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setLabel('前へ').setStyle(ButtonStyle.Secondary)
      .setCustomId(prefix + 'prev:' + Math.max(1, page - 1)).setDisabled(page <= 1)
  )
  if (kind === 'debug-list') row.addComponents(
    new ButtonBuilder().setLabel('更新').setStyle(ButtonStyle.Secondary).setCustomId(prefix + 'refresh:' + page)
  )
  row.addComponents(
    new ButtonBuilder().setLabel('次へ').setStyle(ButtonStyle.Primary)
      .setCustomId(prefix + 'next:' + Math.min(pages, page + 1)).setDisabled(page >= pages)
  )
  return { embeds:[embed], components:[row], allowedMentions:{parse: []} }
}

export function listPage<T>(users: T[], page: number) {
  const pages = Math.max(1, Math.ceil(users.length / size))
  const current = Math.min(pages, Math.max(1, page))
  return { pages, current, visible: users.slice((current - 1) * size, current * size) }
}

export async function listReply(owner: string, page: number, all: () => Link[],
  client: Pick<ResoniteClient, 'contactName' | 'getUsername' | 'getPresence'>,
  syncedAt: ReadonlyMap<string, number>) {
  function roster() {
    const users = []
    let waiting = false
    for (const link of all()) {
      if (!link.enabled) continue
      const { mutual, state } = client.getPresence(link.res)
      if (mutual === false) continue
      const checked = syncedAt.get(link.discord)
      if (!mutual || !deliveryConfirmed(checked, Date.now())) {
        waiting = true
        continue
      }
      users.push({ id:link.res, discord:link.discord, name:client.contactName(link.res), state:state ?? 'unknown' as const })
    }
    users.sort((a,b) => order[a.state] - order[b.state] ||
      (a.name ?? '').localeCompare(b.name ?? '', 'ja') || a.id.localeCompare(b.id))
    return { users, waiting }
  }

  // Resolve only the requested page. A second pass handles membership changes
  // during a lookup without rendering names from the previous snapshot.
  const resolved = new Map<string,string>()
  for (let attempt = 0; attempt < 2; attempt++) {
    const { visible } = listPage(roster().users, page)
    const missing = visible.filter(u => !u.name && !resolved.has(u.id))
    if (!missing.length) break
    await Promise.all(missing.map(async u => {
      const name = await client.getUsername(u.id).catch(() => '')
      resolved.set(u.id, name)
    }))
  }
  const { users, waiting } = roster()
  if (!users.length) return pageReply(notice(waiting ? 'メンバーを確認中です。少し待ってからお試しください。' : '同期中のメンバーはいません。'), owner)
  const { pages, current, visible } = listPage(users, page)
  const names = await Promise.all(visible.map(u =>
    displayName(u.id, client.getUsername, u.name ?? resolved.get(u.id) ?? '')))
  const summary = Object.keys(labels).map(key => {
    const state = key as keyof typeof labels
    return labels[state] + ' ' + users.filter(u => u.state === state).length + '人'
  })
  const lines = visible.map((u,i) => labels[u.state].split(' ')[0] + ' ' + names[i].replace(/[\r\n]+/g,' ') + '（' + userMention(u.discord) + '）')
  const footer = [current + ' / ' + pages + ' ページ']
  if (waiting) footer.push('一部のメンバーを確認中')
  const embed = new EmbedBuilder().setColor(0x5268dc)
    .setDescription(summary.join('　') + '\n\n' + lines.join('\n'))
    .setFooter({ text:footer.join('  ·  ') })
  return pageReply(embed, owner, current, pages)
}
