# Resonite Discord Role Sync

専用の Resonite アカウントから見える相互フレンドの状態を Discord の表示用ロールに同期します。対象は管理者が照合し、本人が有効化した人だけです。1サーバー、1プロセス用です。

Node.js 24 / TypeScript / @microsoft/signalr / discord.js / SQLite。Discord Gateway と Resonite Cloud に外向きに接続します。公開ポートは不要です。

## OCI でのセットアップ

1. bot と applications.commands のスコープで専用の Discord アプリを招待します。Bot には「ロールの管理」を付与し、管理者権限は付与しません。Gateway を使うため Interactions Endpoint URL は空欄にします。
2. 権限ゼロ、チャンネルの権限上書きなしの表示用ロールを2つ用意し、Bot の最上位ロールより下に置きます。既存の権限付与や外部サービスのアクセス制御に使うロールを指定しないでください。
3. 専用 Resonite アカウントと対象者が相互フレンドになっていることを確認します。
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

[Resonite Wiki](https://wiki.resonite.com/API#Authentication) によると rememberMe の期限は30日です。期限前または認証エラー時は再度 login.ts を実行し、docker compose restart bot で読み直します。自動再認証はありません。環境変数 RESONITE_SESSION_TOKEN を設定した場合はファイルより優先されます。.env を変えた場合は docker compose up -d --force-recreate を使います。

## 本人確認と動作テスト

DRY_RUN=true が既定です。ログイン、コマンド登録と SQLite への同意情報の保存は行います。Discord のロールは解除も含めて変更しません。

- 管理者は本人の Discord と Resonite の両方で同一人物と確認してください。例として Discord の DM で渡した一時コードを専用アカウントへ本人から送り返してもらい、送信者の U-ID と照合します。Bot はこの確認を自動化しません。
- サーバー管理権限のある人が `/resonite-sync link member:@対象者 id:U-...` で仮登録します。同じ ID の上書きは拒否します。
- 本人が `/resonite-sync status` で登録先と公開範囲を確認し、`/resonite-sync enable id:U-...` で同意します。表示は他のメンバーから見え、変更履歴が Discord の監査ログに残る場合があります。
- 本人が `/resonite-sync disable` を実行すると同期を停止します。通常運転時は次の処理で両ロールを外します。ID の対応表は残ります。
- テスト用メンバーで起動時の状態、ログイン、離席、Invisible、ログアウト、再起動後の状態を status とログで確認します。hold は未取得、clear は両ロール解除予定です。結果が一致するまで検証モードを維持してください。
- 本番反映は .env を DRY_RUN=false に変更して `docker compose up -d --force-recreate`。検証時に同意済みの人も対象です。停止する前に必要な解除を済ませてください。

## 同期と障害時の動作

[SignalR](https://wiki.resonite.com/API#SignalR) の直接 WebSocket 接続と [ResoNet-Lib](https://github.com/Reso-Net/ResoNet-Lib/blob/main/src/client.js) で使われている RequestStatus(userId, true) を採用しています。起動・再接続時と約60秒ごとに相互フレンドを確認して状態を要求します。ReceiveStatusUpdate を受け取ると通常は約2秒以内に差分確認を開始します。実際の配信形式、複数端末の扱い、初期状態の応答は実アカウントでの検証が必要です。

- Online / Sociable / Away / Busy はオンライン、Offline / Invisible はオフラインです。その他の値や切断は状態不明です。3分間更新がない値は破棄します。
- 状態不明時は約5分表示を維持し、復旧しなければ両ロールを解除します。相互フレンド解除を検出した場合は猶予を置きません。Bot 停止中や Discord 障害中は表示が残ることがあります。
- 再接続は5秒から最大5分の間隔で再試行します。失敗が続く場合は認証期限、通信、権限を確認してください。Discord の更新は対象ロールの個別削除と追加のみです。
- data/bot.sqlite にはユーザーIDの対応と同意フラグを保存します。ワールドやプレゼンス履歴は保存しません。バックアップや削除時は Bot を停止し、トークンと個人情報の扱いに注意してください。

## 開発

Node.js 24 で `npm ci`、`npm run check`、`npm test`。テストは実アカウントを使用しません。Docker ビルド時も型チェックとテストを実行します。
