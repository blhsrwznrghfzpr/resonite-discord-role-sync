import { resolveUsername } from './username.ts'
import type { DatabaseSync } from 'node:sqlite'
import { uid, type Link } from './policy.ts'
import type { friendRequests } from './request.ts'

export const registrationHelp = '自分の Resonite ユーザー名で /enable username:名前 または /enable id:U-... のどちらか一方を指定してください。'
export const disclosure = '有効化すると状態がサーバー内で公開され、変更は監査ログに残る場合があります。'

export function registrations(db: DatabaseSync, request: ReturnType<typeof friendRequests>,
  changed: (previous?: Link) => void) {
  db.exec('CREATE TABLE IF NOT EXISTS links(discord TEXT PRIMARY KEY, res TEXT UNIQUE NOT NULL, enabled INTEGER NOT NULL DEFAULT 0)')
  const get = (id: string) => db.prepare('SELECT * FROM links WHERE discord=?').get(id) as Link | undefined
  const all = () => db.prepare('SELECT * FROM links').all() as Link[]
  const taken = db.prepare('SELECT 1 FROM links WHERE res=? AND discord<>?')
  const save = db.prepare(`INSERT INTO links(discord,res,enabled) VALUES(?,?,1)
    ON CONFLICT(discord) DO UPDATE SET res=excluded.res, enabled=1`)
  // Reserve the Discord account before lookup, then the canonical Resonite ID.
  const pending = new Map<string, symbol>()
  const reserved = new Set<string>()

  async function enable(id: string, input: string | null, username: string | null = null) {
    if ((input === null) === (username === null)) return registrationHelp
    const busy = '有効化を処理中です。少し待ってからお試しください。'
    if (pending.has(id)) return busy
    const attempt = Symbol()
    pending.set(id, attempt)
    const active = () => pending.get(id) === attempt
    let reservation: string | undefined
    try {
      let value = input?.trim()
      if (username !== null) {
        try {
          value = await resolveUsername(username.trim())
        } catch {
          return 'Resonite でユーザー名を確認できません。後ほど再試行するか U-ID を指定してください。'
        }
        if (!active()) return '有効化を取り消しました。'
        if (!value) return '一致するユーザーが見つかりません。大文字・小文字を含めて名前を確認するか U-ID を指定してください。'
      }
      if (!value || !uid.safeParse(value).success) return registrationHelp
      if (reserved.has(value)) return busy
      const previous = get(id)
      if (previous?.enabled && previous.res !== value) {
        return '別の U-ID で同期中です。変更するには /disable で停止してください。'
      }
      if (taken.get(value, id)) return 'その U-ID はすでに登録されています。'
      reserved.add(value)
      reservation = value
      const result = await request(value, active)
      if (!active() || result === 'cancelled') return '有効化を取り消しました。'
      if (result === 'blocked') return '申請できない関係です。U-ID とフレンド設定を確認してください。'
      if (result === 'busy' || result === 'cooldown') return '申請を確認中です。1分後に再度お試しください。'
      if (result === 'unknown') return '申請結果を確認できません。同期設定は変更していません。1分後に再度 /enable を実行してください。'
      save.run(id, value)
      if (!previous?.enabled) changed(previous)
      if (result === 'pending') return '登録しました。申請済みです。Resonite で承認すると同期が始まります。'
      if (result === 'sent') return '登録してフレンド申請を送りました。Resonite で承認すると同期が始まります。'
      return value + ' の同期を有効化しました。相互フレンド確認後に反映します。'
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
    return '同期を停止しました。表示ロールの解除は次の同期処理で行います。'
  }
  return { get, all, enable, disable }
}
