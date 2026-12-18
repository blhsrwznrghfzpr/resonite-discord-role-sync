# Resonite Discord Role Sync

専用の Resonite アカウントから見える相互フレンドの状態を Discord の表示用ロールに同期します。対象は管理者が照合し、本人が有効化した人だけです。1サーバー、1プロセス用です。

Node.js 24 / TypeScript / @microsoft/signalr / discord.js / SQLite。Discord Gateway と Resonite Cloud に外向きに接続します。公開ポートは不要です。

## OCI でのセットアップ

1. bot と applications.commands のスコープで専用の Discord アプリを招待します。Bot には「ロールの管理」を付与し、管理者権限は付与しません。Gateway を使うため Interactions Endpoint URL は空欄にします。
2. 権限ゼロ、チャンネルの権限上書きなしの表示用ロールを2つ用意し、Bot の最上位ロールより下に置きます。既存の権限付与や外部サービスのアクセス制御に使うロールを指定しないでください。
3. 専用 Resonite アカウントの U-ID を確認します。事前の相互フレンド登録は任意です。
4. Docker Compose v2 を使える Linux ホストで以下を実行します。既存の data ディレクトリは流用しないでください。

```sh
git clone https://github.com/blhsrwznrghfzpr/resonite-discord-role-sync.git
cd resonite-discord-role-sync
umask 077
cp .env.example .env
sudo install -d -m 700 -o 1000 -g 1000 data
# .env に Discord Bot トークン、サーバーID、ロールID 2つ、専用アカウントの U-ID を記入
docker compose build
docker compose run --rm bot node src/login.ts
docker compose up -d
docker compose logs -f bot
```

ログインはユーザー名、パスワード、必要なら TOTP を対話入力します。入力は非表示です。マシンIDとセッショントークンは data に保存し、パスワードや TOTP は保存しません。コンテナ内の UID 1000 に書き込みを許可してください。SELinux 環境では専用ディレクトリのラベルも確認してください。

[Resonite Wiki](https://wiki.resonite.com/API#Authentication) によると rememberMe の期限は30日です。Bot は起動時と延長成功から約12時間後に [PATCH /userSessions](https://github.com/Lexevolution/mvcontact-bot/blob/main/index.js) を呼び、有効なセッションを延長します。検証モードでも延長を行います。通信障害時は1分から最大1時間まで間隔を延ばして再試行し、429 の Retry-After も尊重します。この API は非公式のため、実際の期限延長は運用時に確認してください。

失効・取り消し済みのセッションを再発行する機能はありません。401/403 の場合はログに再ログインが必要な旨が出ます。次のコマンドで再取得します。

```sh
docker compose run --rm bot node src/login.ts
docker compose restart bot
```

環境変数 RESONITE_SESSION_TOKEN を設定した場合はファイルより優先されます。.env を変えた場合は docker compose up -d --force-recreate を使います。

## 本人確認と動作テスト

DRY_RUN=true が既定です。ログイン、コマンド登録と SQLite への同意情報の保存は行います。Discord のロールは解除も含めて変更しません。Resonite のフレンド申請・承認も行いません。新規申請または承認が必要な場合はプレビューのみで、設定は有効化されません。

- 管理者は本人の Discord と Resonite の両方で同一人物と確認してください。例として Discord の DM で渡した一時コードを別の確認用アカウントへ本人から送り返してもらい、送信者の U-ID と照合します。Bot はこの確認を自動化しません。
- サーバー管理権限のある人が `/resonite-sync link member:@対象者 id:U-...` で仮登録します。同じ ID の上書きは拒否します。
- 本人が `/resonite-sync status` で登録先と公開範囲を確認し、`/resonite-sync enable id:U-...` で同意します。本番では登録済みの U-ID に専用アカウントから申請します。既に送信済みなら再送せず、相手からの申請があれば承認します。相互フレンドなら追加操作はありません。ブロック・無視中や不明な関係には送信しません。表示は他のメンバーから見え、変更履歴が Discord の監査ログに残る場合があります。
- 申請を受け取った本人が Resonite で承認すると、次の連絡先取得時（通常約60秒以内）に同期対象になります。承認待ちの間はロールを付与しません。申請結果が不明な場合は1分以上待ってから再度 enable を実行します。再起動・同期処理からの自動再申請はありません。
- 本人が `/resonite-sync disable` を実行すると同期を停止します。通常運転時は次の処理で両ロールを外します。ID の対応表、送信済みの申請、既存のフレンド関係は残ります。
- テスト用メンバーで起動時の状態、ログイン、離席、Invisible、ログアウト、再起動後の状態を status とログで確認します。hold は未取得、clear は両ロール解除予定です。結果が一致するまで検証モードを維持してください。
- 本番反映は .env を DRY_RUN=false に変更して `docker compose up -d --force-recreate`。検証時に同意済みの人も対象です。検証時に申請がプレビューされた人は本番で再度 enable を実行してください。停止する前に必要な解除を済ませてください。

## 同期と障害時の動作

[SignalR](https://wiki.resonite.com/API#SignalR) の直接 WebSocket 接続と [ResoNet-Lib](https://github.com/Reso-Net/ResoNet-Lib/blob/main/src/client.js) で使われている RequestStatus(userId, true) を採用しています。起動・再接続時と約60秒ごとに相互フレンドを確認して状態を要求します。ReceiveStatusUpdate を受け取ると通常は約2秒以内に差分確認を開始します。実際の配信形式、複数端末の扱い、初期状態の応答は実アカウントでの検証が必要です。

- Online / Sociable / Away / Busy はオンライン、Offline / Invisible はオフラインです。その他の値や切断は状態不明です。3分間更新がない値は破棄します。
- 状態不明時は約5分表示を維持し、復旧しなければ両ロールを解除します。相互フレンド解除を検出した場合は猶予を置きません。Bot 停止中や Discord 障害中は表示が残ることがあります。
- 再接続は5秒から最大5分の間隔で再試行します。失敗が続く場合は認証期限、通信、権限を確認してください。Discord の更新は対象ロールの個別削除と追加のみです。
- data/bot.sqlite にはユーザーIDの対応と同意フラグを保存します。ワールドやプレゼンス履歴は保存しません。バックアップや削除時は Bot を停止し、トークンと個人情報の扱いに注意してください。

## 開発

Node.js 24 で `npm ci`、`npm run check`、`npm test`。テストは実アカウントを使用しません。Docker ビルド時も型チェックとテストを実行します。
