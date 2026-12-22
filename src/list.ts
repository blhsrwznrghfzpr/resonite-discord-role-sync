import { EmbedBuilder, userMention } from 'discord.js'
import type { Link } from './policy.ts'
import type { ResoniteClient } from './resonite/index.ts'
import { displayName, notice } from './replies.ts'

const size = 10
const labels = { online:'🟢 オンライン', offline:'⚫ オフライン', unknown:'🟡 未確認' }
const order = { online:0, offline:1, unknown:2 }

export async function listReply(page: number, all: () => Link[],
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

  const { users, waiting } = roster()
  if (!users.length) return notice(waiting ? 'メンバーを確認中です。少し待ってからお試しください。' : '同期中のメンバーはいません。')
  const pages = Math.ceil(users.length / size)
  if (!Number.isSafeInteger(page) || page < 1 || page > pages) return notice('全' + pages + 'ページです。')
  const start = (page - 1) * size
  const visible = users.slice(start, start + size)
  const names = await Promise.all(visible.map(u => displayName(u.id, client.getUsername, u.name)))
  // A member may have withdrawn while a missing contact name was being fetched.
  const latest = roster()
  if (latest.users.length !== users.length || latest.users.some((u,i) =>
    u.id !== users[i].id || u.discord !== users[i].discord || u.state !== users[i].state)) return notice('一覧が更新されました。もう一度 /list を実行してください。')

  const summary = Object.keys(labels).map(key => {
    const state = key as keyof typeof labels
    return labels[state] + ' ' + users.filter(u => u.state === state).length + '人'
  })
  const lines = visible.map((u,i) => labels[u.state].split(' ')[0] + ' ' + names[i].replace(/[\r\n]+/g,' ') + '（' + userMention(u.discord) + '）')
  const footer = [page + ' / ' + pages + ' ページ']
  if (page < pages) footer.push('次へ /list page:' + (page + 1))
  if (latest.waiting) footer.push('一部のメンバーを確認中')
  return new EmbedBuilder().setColor(0x5268dc)
    .setDescription(summary.join('　') + '\n\n' + lines.join('\n'))
    .setFooter({ text:footer.join('  ·  ') })
}
