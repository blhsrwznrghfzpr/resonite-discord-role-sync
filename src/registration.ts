import type { DatabaseSync } from 'node:sqlite'
import type { Link } from './policy.ts'
import { resolveUsername, uid, type RequestFriend } from './resonite/index.ts'

export const registrationHelp = 'ユーザー名かIDを1つ指定してください。'

export function registrations(db: DatabaseSync, request: RequestFriend,
  changed: (previous?: Link, activated?: string) => void) {
  db.exec('CREATE TABLE IF NOT EXISTS links(discord TEXT PRIMARY KEY, res TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL DEFAULT 0)')
  const get = (id: string) => db.prepare('SELECT * FROM links WHERE discord=?').get(id) as Link | undefined
  const all = () => db.prepare('SELECT * FROM links').all() as Link[]
  const taken = db.prepare('SELECT 1 FROM links WHERE res=? AND discord<>?')
  const save = db.prepare(`INSERT INTO links(discord,res,enabled) VALUES(?,?,1)
    ON CONFLICT(discord) DO UPDATE SET res=excluded.res, enabled=1`)
  // Reserve the Discord account before lookup, then the canonical Resonite ID.
  const pending = new Map<string, symbol>()
  const reserved = new Set<string>()

  async function enable(id: string, input: string | null = null, username: string | null = null) {
    if (input !== null && username !== null) return registrationHelp
    const busy = '処理中です。少しお待ちください。'
    if (pending.has(id)) return busy
    const attempt = Symbol()
    pending.set(id, attempt)
    const active = () => pending.get(id) === attempt
    let reservation: string | undefined
    try {
      const previous = get(id)
      const resume = input === null && username === null
      if (resume && !previous) return '初回は /enable にユーザー名かIDを指定してください。'
      let value = resume ? previous?.res : input?.trim()
      if (username !== null) {
        try {
          value = await resolveUsername(username.trim())
        } catch {
          return '名前を確認できません。後でお試しください。'
        }
        if (!active()) return '有効化を取り消しました。'
        if (!value) return '名前が見つかりません。大文字・小文字をご確認ください。'
      }
      if (!value || !uid.safeParse(value).success) return registrationHelp
      if (reserved.has(value)) return busy
      if (previous?.enabled && previous.res !== value) {
        return '別のアカウントで同期中です。先に /disable を実行してください。'
      }
      if (taken.get(value, id)) return 'このアカウントは登録済みです。'
      reserved.add(value)
      reservation = value
      const result = await request(value, active)
      if (!active() || result === 'cancelled') return '有効化を取り消しました。'
      if (result === 'blocked') return '申請できません。フレンド設定をご確認ください。'
      if (result === 'busy' || result === 'cooldown') return '申請を確認中です。1分後に再度お試しください。'
      if (result === 'unknown') return '申請結果が不明です。1分後に /enable をお試しください。'
      save.run(id, value)
      if (!previous?.enabled) changed(previous, value)
      return { res: value, username: username?.trim(), outcome: result, resumed: resume && !previous?.enabled }
    } finally {
      if (active()) pending.delete(id)
      if (reservation) reserved.delete(reservation)
    }
  }

  function disable(id: string) {
    const cancelled = pending.delete(id)
    const link = get(id)
    if (!link) return cancelled ? '有効化を取り消しました。' : '未登録です。'
    db.prepare('UPDATE links SET enabled=0 WHERE discord=?').run(id)
    changed(link)
    return { res: link.res, outcome: 'disabled' as const }
  }
  return { get, all, enable, disable }
}
