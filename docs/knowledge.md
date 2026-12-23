# 同期の仕組みとトラブルシューティング

## 状態とロールの対応

| Resonite から見える状態 | Discord での扱い |
| --- | --- |
| Online、Sociable、Away、Busy | `Resonite Online` |
| Offline、Invisible、オフラインと推定 | `Resonite Offline` |
| 状態不明になってから5分未満 | `hold` で現在のロールを維持 |
| 状態不明が5分以上続いた場合 | `clear` で両方のロールを解除 |
| 同期停止、相互フレンドでないことを確認 | 猶予を置かず両方のロールを解除 |

`hold` と `clear` は Bot の判定です。Discord への反映に失敗すると、実際のロールと一致しないことがあります。

## 通知と定期照会

Bot は [SignalR](https://wiki.resonite.com/API#SignalR) で `ReceiveStatusUpdate` を受け取ります。判定が変わると通常は約2秒以内にロールの差分確認を始めます。同じ判定の通知は受信時刻だけを更新します。

| タイミング | 処理 |
| --- | --- |
| 起動・SignalR 再接続時、同期ループが30秒を超えて途絶えた後 | 定期照会の期限に達していれば同期中の相互フレンド全員を照会。それ以外は相互フレンドを再確認し、前回オンラインまたは記録なしの人を照会。オフライン（推定を含む）は通知か次の定期照会まで保持 |
| 約10分ごと | 連絡先一覧を取得し、同期中の相互フレンドごとに [RequestStatus(userId, true)](https://github.com/Reso-Net/ResoNet-Lib/blob/main/src/client.js) を1回実行 |
| 新規登録・再有効化・フレンド申請時 | 連絡先を再確認し、未照会の相互フレンドだけに状態を要求 |
| 約1分ごと | Discord の在籍・ロール確認、診断ログの集計 |

状態要求への応答と、本人の状態を伝える通知は別々に届きます。**定期照会の間に通知がないだけではオフラインになりません。**

- **通知なしでログアウトした場合** — 次の状態要求が成功してから15秒待ちます。要求開始からその間に本人の通知が届かなければオフラインと推定します。ログアウトのタイミングによっては反映まで約10分と15秒かかります。通知配信だけが止まった場合にも同じ推定が起こり得ます。
- **通知が遅れた場合** — 新しい有効な通知を優先します。要求の完了より先に通知が届いた場合も、その要求でオフラインと推定することはありません。
- **通信に失敗した場合** — 切断・要求失敗時は推定を取り消し、状態不明として扱います。次の照会が遅れた場合、最後の有効な通知から11分30秒を超えると状態の保持期限が切れます。推定中は最後に成功した要求が基準です。
- **未対応の状態値を受け取った場合** — そのユーザーのオフライン推定を取り消し、状態不明として扱います。

## 症状から調べる

### 登録できない、一覧に出ない

- 名前は前後の空白を除き、大文字・小文字を区別します。名前の照合に失敗した場合は申請しません。登録後は U-ID で照合するため改名後の再登録は不要です。
- 他の Discord アカウントに登録済みの U-ID は、同期停止中も使用できません。Bot はアカウントの所有者を確認できません。
- 申請済みなら再送せず、相手から届いた申請があれば承認します。ブロック・無視中や関係不明の場合は送信しません。申請結果が不明な場合は1分以上待ってから `/enable` を再実行します。再起動や定期照会では自動申請しません。
- `/list` は同期中の相互フレンドのうち、直近3分以内に Discord での在籍を確認できた人だけを表示します。ページ移動時に一覧を再計算します。メンション通知は送りません。

### ロールが変わらない

管理者は `/debug` で登録者ごとの判定、最後の状態要求・有効な通知・最終同期の時刻を確認できます。`clear`、`hold`、相互フレンド未成立の順に優先して10人ずつ表示します。「更新」は Bot が保持する情報を読み直すだけで、Resonite に追加の照会を送りません。表示は Bot の判定で、Discord の現在のロールを直接取得した結果ではありません。

同期停止中は Discord の登録先のみ、直近3分以内に Discord の在籍を確認できなかった場合は Resonite の名前と U-ID を伏せて表示します。

管理者は `/debug member:@対象者` で登録先、相互フレンド関係、最後の状態要求と有効な通知の時刻、推定や解除の理由を確認できます。自分の診断を見る場合も自分を指定します。時刻は Discord の端末のタイムゾーンで表示されます。

`/status` の「最終同期」は、Bot 起動後に判定と Discord ロールの一致を最後に確認した時刻です。ロールを変更せずに一致を確認した場合も更新されます。通知を受け取った時刻とは異なります。

```sh
docker compose logs --no-log-prefix --since 30m bot | grep -E 'Presence diagnostics|SignalR|Contacts unavailable|Resonite sync failed|Member sync failed|Role check|Display roles|Untracked role'
```

| 症状 | 確認すること |
| --- | --- |
| コマンドが出ない | [同期先の選択](setup.md) と `Discord ready` の有無 |
| `Contacts unavailable`、`Resonite sync failed` | ネットワークと認証。セッション拒否時は [再ログイン](setup.md) |
| `Member sync failed`、ロール関連の警告 | 対象者の在籍、Bot の「ロールの管理」、ロールの上下関係、表示ロールの権限と上書き |
| `Untracked role` | 作成予定のロールと同名の既存ロールの用途を確認し、名前の衝突を解消 |

Bot は表示ロールを ID で追跡し、改名後も同じロールを使います。削除された場合は次の同期で再作成します。権限付きのロールや、Bot が管理していない同名のロールを転用しません。Bot を停止しても既存のロールは残るため、必要な解除は停止前に済ませてください。

### 診断ログの読み方

`Presence diagnostics` は監視対象全体の集計です。照会のない分は `sent=0` が正常です。通知は照会と一対一で対応せず、集計区間をまたぐこともあります。

| 項目 | 意味 |
| --- | --- |
| `watched` | 監視対象の人数 |
| `sent` / `sendFailed` | 状態要求の成功数 / タイムアウトを含む失敗数 |
| `valid` / `unsupported` | 判定できた通知数 / 未対応の値を含む通知数 |
| `malformed` | 形式を検証できなかった通知数。監視対象外も含む |
| `expired` | 保持期限が切れた件数 |
| `hold` / `clear` | 状態不明のうち、集計時点で猶予内の人数 / 猶予を過ぎた人数 |

集計には個人の名前、ID、状態値、通知内容を含めません。個別の通知時刻はメモリ上だけで保持し、同期停止、相互フレンドの解除検出、再起動で消去します。SQLite には同期先、表示ロール、ユーザー ID の対応、同意フラグと最新のオンライン・オフライン判定を保存します。同期停止や相互フレンドの解除検出で判定を削除します。ワールドや状態の履歴は保存しません。

## 開発とテスト

Node.js 24 と TypeScript を使用します。以下のテストに実アカウントは不要です。公開・更新処理のテストは Linux と Python 3.10 以上で実行します。

```sh
npm ci
npm run check
npm test
python3 -m unittest discover -s deploy -v
```

| 処理 | 実装 |
| --- | --- |
| コマンド、Discord への反映 | [main.ts](../src/main.ts)、[commands.ts](../src/commands.ts)、[list.ts](../src/list.ts)、[debug-list.ts](../src/debug-list.ts) |
| 登録と同意、同期先、ロール | [registration.ts](../src/registration.ts)、[guild.ts](../src/guild.ts)、[policy.ts](../src/policy.ts)、[roles.ts](../src/roles.ts) |
| ログインとセッション管理 | [login.ts](../src/login.ts)、[session.ts](../src/resonite/session.ts) |
| 通知、定期照会、状態判定 | [client.ts](../src/resonite/client.ts)、[presence.ts](../src/resonite/presence.ts)、[status.ts](../src/status.ts) |

アプリは [Resonite クライアント](../src/resonite/index.ts) を通して API を利用します。認証情報の保存や Discord、SQLite の処理は呼び出し側が担当します。

- `createSession` はログイン先の U-ID を照合してトークンを返します。`resolveUsername` は名前が一致しなければ `undefined` を返し、通信障害時は例外を投げます。
- `createResoniteClient` はセッション延長を開始します。`refresh(ids)` に監視対象を渡すと、クライアントが接続と照会間隔を管理します。`onChange` 時に `getPresence(id)` で相互フレンド判定と状態を取得します。
- `requestFriend(id, active)` は本人の同意がある場合だけ呼びます。`active` で送信直前にも同意を確認します。監視解除時は `forget(id)` を呼んで以後の監視対象から外し、終了時は `await client.stop()` で接続とタイマーを停止します。

[README](../README.md) · [セットアップ](setup.md) · [本番の更新と復旧](deployment.md)
