import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, userMention } from 'discord.js'
import type { Link } from './policy.ts'
import type { ResoniteClient } from './resonite/index.ts'
import { displayName, notice } from './replies.ts'

const size = 10
const labels = { online:'🟢 オンライン', offline:'⚫ オフライン', unknown:'🟡 未確認' }
const order = { online:0, offline:1, unknown:2 }

export function listDestination(customId: string, owner: string) {
  const match = /^list:(\d+):(prev|next):([1-9]\d*)$/.exec(customId)
  if (!match || match[1] !== owner) return
  const page = Number(match[3])
  if (Number.isSafeInteger(page)) return page
}

function reply(embed: EmbedBuilder, owner: string, page = 1, pages = 1) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setLabel('前へ').setStyle(ButtonStyle.Secondary)
      .setCustomId('list:' + owner + ':prev:' + Math.max(1, page - 1)).setDisabled(page <= 1),
    new ButtonBuilder().setLabel('次へ').setStyle(ButtonStyle.Primary)
      .setCustomId('list:' + owner + ':next:' + Math.min(pages, page + 1)).setDisabled(page >= pages)
  )
  return { embeds:[embed], components:[row], allowedMentions:{parse: []} }
}

export async function listReply(owner: string, page: number, all: () => Link[],
  client: Pick<ResoniteClient, 'contactName' | 'getUsername' | 'getPresence'>,
  memberChecks: ReadonlyMap<string, number>) {
  function roster() {
    const users = []
    let waiting = false
    for (const link of all()) {
      if (!link.enabled) continue
      const { mutual, state } = client.getPresence(link.res)
      if (mutual === false) continue
      const checked = memberChecks.get(link.discord)
      if (!mutual || checked === undefined || Date.now() - checked > 180000) {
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
  const slice = (users: ReturnType<typeof roster>['users']) => {
    const pages = Math.max(1, Math.ceil(users.length / size))
    const current = Math.min(pages, Math.max(1, page))
    return { pages, current, visible: users.slice((current - 1) * size, current * size) }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const { visible } = slice(roster().users)
    const missing = visible.filter(u => !u.name && !resolved.has(u.id))
    if (!missing.length) break
    await Promise.all(missing.map(async u => {
      const name = await client.getUsername(u.id).catch(() => '')
      resolved.set(u.id, name)
    }))
  }
  const { users, waiting } = roster()
  if (!users.length) return reply(notice(waiting ? 'メンバーを確認中です。少し待ってからお試しください。' : '同期中のメンバーはいません。'), owner)
  const { pages, current, visible } = slice(users)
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
  return reply(embed, owner, current, pages)
}
