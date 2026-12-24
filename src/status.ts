import type { Target } from './policy.ts'
import type { PresenceDiagnostics } from './resonite/index.ts'

function timestamp(ms: number) {
  const seconds = Math.floor(ms / 1000)
  return '<t:' + seconds + ':T>（<t:' + seconds + ':R>）'
}

export function statusText(goal: Target, info: PresenceDiagnostics, expiry?: number) {
  const lines: string[] = []
  if (goal === 'hold' || goal === 'clear') {
    lines.push(goal === 'hold' ? '状態不明（hold）・現在のロールを維持' :
      '状態不明が5分以上継続（clear）・両方の表示ロールを外す判定')
    switch (info.reason) {
      case 'expired': lines.push('定期照会の間隔を超えて状態を確認できず、保持期限が切れました。'); break
      case 'unsupported': lines.push('判定できない状態の通知を受信しました。'); break
      case 'disconnected': lines.push('接続または同期が途切れた後、有効な状態通知を待っています。'); break
      default: lines.push('まだ有効な状態通知を受信していません。')
    }
    if (goal === 'hold' && expiry !== undefined) {
      lines.push(timestamp(expiry) + ' まで状態不明なら、両方の表示ロールを外します。')
    }
  } else lines.push(goal === 'online' ? 'オンライン（online）' : 'オフライン（offline）')
  if (goal === 'offline' && info.reason === 'inferredOffline') {
    lines.push('状態要求の成功後、15秒以上通知が届かなかったためオフラインと推定しています。')
  }
  if (goal === 'offline' && info.reason === 'savedOffline') {
    lines.push('復帰前の判定を保持中です。通知または次の定期照会で更新します。')
  }
  lines.push('最後の状態要求　' + (info.requestedAt === undefined ? '未送信' : timestamp(info.requestedAt)))
  lines.push('最後に受信した有効な通知　' + (info.receivedAt === undefined ? '未受信' : timestamp(info.receivedAt)))
  return lines.join('\n')
}
