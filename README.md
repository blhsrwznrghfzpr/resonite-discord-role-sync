# Resonite Discord Role Sync

専用の Resonite アカウントから見える相互フレンドの状態を Discord の表示用ロールに同期します。メンバー自身が Discord で U-ID を登録して有効化します。1サーバー、1プロセス用です。

Node.js 24 / TypeScript / @microsoft/signalr / discord.js / SQLite。Discord Gateway と Resonite Cloud に外向きに接続します。公開ポートは不要です。

## OCI でのセットアップ

1. bot と applications.commands のスコープで専用の Discord アプリを対象サーバーに招待します。サーバー ID の入力は不要です。Bot には「ロールの管理」を付与し、管理者権限は付与しません。Gateway を使うため Interactions Endpoint URL は空欄にします。
2. 表示用ロールは本番モードで Bot が自動作成します。事前のロール作成や ID の指定は不要です。
3. 専用 Resonite アカウントの U-ID を確認します。事前の相互フレンド登録は任意です。
4. Docker Compose v2 を使える Linux ホストで以下を実行します。既存の data ディレクトリは流用しないでください。

```sh
git clone https://github.com/blhsrwznrghfzpr/resonite-discord-role-sync.git
cd resonite-discord-role-sync
umask 077
cp .env.example .env
sudo install -d -m 700 -o 1000 -g 1000 data
# .env に Discord Bot トークンと専用 Resonite アカウントの U-ID を記入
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

## Discord サーバーの自動選択

Bot は Discord の参加先を確認し、初回は参加先が1件になった時点でコマンドを登録します。招待前に起動してもそのまま待機します。複数のサーバーに参加済みなら、対象の1件だけに絞ると再起動せずに処理を開始します。

同期先は SQLite に保存します。以後は他のサーバーに招待されても、保存済みのサーバーだけで動作します。そのサーバーから退出すると再招待まで待機します。別のサーバーで運用する場合は、登録情報を引き継がないよう新しい data ディレクトリを使ってください。

旧版から更新すると、保存済みの表示ロールから同期先を引き継ぎます。検証モードで登録だけ済ませて表示ロールがまだない場合は、初回起動時に限り旧設定の `DISCORD_GUILD_ID` を参照します。

## 表示用ロール

本番モード（`DRY_RUN=false`）では、起動後の最初の同期時に Bot が `Resonite Online` と `Resonite Offline` を作成します。登録者がいなくても作成します。ロールには権限を付けず、メンションとメンバー一覧での別表示はオフにします。

- サーバーごとに作成したロールの ID を SQLite に保存します。再起動やロール名の変更後も同じロールを使い、削除されたロールは次の同期で再作成します。
- 表示用ロールは Bot のロールより下に置き、権限の付与、チャンネルの権限上書き、外部サービスのアクセス制御には使わないでください。編集できない場合や権限・上書きがある場合はロール同期を停止します。
- 作成予定の名前と同じロールがすでにあり、保存済みの ID と一致しない場合は作成と同期を見送ります。既存ロールの用途を確認して名前を変更すると、次の同期で再試行します。
- 旧版の `DISCORD_ONLINE_ROLE_ID` と `DISCORD_OFFLINE_ROLE_ID` は廃止しました。旧ロールとそのメンバーへの割り当ては自動で削除されません。移行時は旧ロールの表示が残らないようにしてください。

## 自己登録と動作テスト

自分の Resonite ユーザー ID を指定して `/enable id:U-...` を実行すると、コマンドを実行した Discord アカウントに登録されます。管理者による事前登録は不要です。状態は他のメンバーにも見え、変更履歴が Discord の監査ログに残る場合があります。

U-ID は自己申告です。Bot は入力した人がその Resonite アカウントを所有しているか確認しません。他人の未登録の U-ID を入力すると、その人へのフレンド申請や状態の公開につながる可能性があります。表示用ロールを本人確認には使わないでください。

DRY_RUN=true が既定です。ログイン、コマンド登録と SQLite への同意情報の保存は行います。Discord のロールの作成・付与・解除は行いません。表示用ロールが未作成の場合はログに作成予定を出し、メンバーごとの差分確認を省略します。Resonite のフレンド申請・承認も行いません。新規申請または承認が必要な場合はプレビューのみで、設定は有効化されません。

- `/status` で登録先と同期状態を確認できます。未登録なら登録方法が表示されます。
- `/enable` を実行すると、本番では入力した U-ID に専用アカウントから申請します。既に送信済みなら再送せず、相手からの申請があれば承認します。相互フレンドなら追加操作はありません。ブロック・無視中や不明な関係には送信しません。申請に失敗した場合、登録は変更されません。
- 別の Discord アカウントに登録済みの U-ID は同期停止中でも使えません。自分の登録先を変更する場合は `/disable` の後に新しい U-ID で `/enable` を実行します。変更に成功すると以前の U-ID は登録から外れます。
- 申請を受け取った本人が Resonite で承認すると、次の連絡先取得時（通常約60秒以内）に同期対象になります。承認待ちの間はロールを付与しません。申請結果が不明な場合は1分以上待ってから再度 `/enable` を実行します。再起動・同期処理からの自動再申請はありません。
- 本人が `/disable` を実行すると同期を停止します。通常運転時は次の処理で両ロールを外します。ID の対応表、送信済みの申請、既存のフレンド関係は残ります。
- テスト用メンバーで起動時の状態、ログイン、離席、Invisible、ログアウト、再起動後の状態を `/status` とログで確認します。hold は未取得、clear は両ロール解除予定です。結果が一致するまで検証モードを維持してください。
- 本番反映は .env を DRY_RUN=false に変更して `docker compose up -d --force-recreate`。検証時に同意済みの人も対象です。検証時に申請がプレビューされた人は本番で再度 `/enable` を実行してください。停止する前に必要な解除を済ませてください。

## 同期と障害時の動作

[SignalR](https://wiki.resonite.com/API#SignalR) の直接 WebSocket 接続と [ResoNet-Lib](https://github.com/Reso-Net/ResoNet-Lib/blob/main/src/client.js) で使われている RequestStatus(userId, true) を採用しています。起動・再接続時と約60秒ごとに相互フレンドを確認して状態を要求します。ReceiveStatusUpdate を受け取ると通常は約2秒以内に差分確認を開始します。実際の配信形式、複数端末の扱い、初期状態の応答は実アカウントでの検証が必要です。

- Online / Sociable / Away / Busy はオンライン、Offline / Invisible はオフラインです。その他の値や切断は状態不明です。3分間更新がない値は破棄します。
- 状態不明時は約5分表示を維持し、復旧しなければ両ロールを解除します。相互フレンド解除を検出した場合は猶予を置きません。Bot 停止中や Discord 障害中は表示が残ることがあります。
- 再接続は5秒から最大5分の間隔で再試行します。失敗が続く場合は認証期限、通信、権限を確認してください。メンバーへのロールの付与・解除は Bot が作成した表示用ロールだけが対象です。
- data/bot.sqlite にはサーバーと表示用ロールの ID、ユーザー ID の対応と同意フラグを保存します。ワールドやプレゼンス履歴は保存しません。バックアップや削除時は Bot を停止し、トークンと個人情報の扱いに注意してください。

## 開発

Node.js 24 で `npm ci`、`npm run check`、`npm test`。テストは実アカウントを使用しません。Docker ビルド時も型チェックとテストを実行します。
