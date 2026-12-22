# Resonite Discord Role Sync

専用の Resonite アカウントから見える相互フレンドの状態を Discord の表示用ロールに同期します。メンバー自身が Discord でユーザー名または U-ID を登録して有効化します。1サーバー、1プロセス用です。

Node.js 24 / TypeScript / @microsoft/signalr / discord.js / SQLite。Discord Gateway と Resonite Cloud に外向きに接続します。公開ポートは不要です。

## GHCR から本番へリリースする

本番は Linux ARM64 の Docker Compose で動作します。Dots などで変更したコードを GitHub の `main` に反映したら、次の手順でリリースします。

1. [Build ARM64 image](https://github.com/blhsrwznrghfzpr/resonite-discord-role-sync/actions/workflows/build.yml) の対象コミットが成功したことを確認します。PR ではテストのみ、`main` ではテストしたイメージを `ghcr.io/blhsrwznrghfzpr/resonite-discord-role-sync:sha-<コミットSHA>` に登録します。
2. [Deploy Production](https://github.com/blhsrwznrghfzpr/resonite-discord-role-sync/actions/workflows/deploy.yml) の **Run workflow** で `main` を選択します。CLI なら `gh workflow run deploy.yml --ref main` です。実行開始時のコミットと現在の main が一致していれば、ビルド済みイメージに `production` タグを付けます。
3. サーバーが約1分ごとにタグを確認し、新しいダイジェストだけを適用します。Actions の成功はタグの更新を示します。本番の反映結果は下記のサーバーログで確認します。

### GHCR への公開に失敗した場合

`Build ARM64 image` は `unknown blob` などの一時的なエラー時に、同じビルド済みイメージの送信を10秒、30秒、60秒待って最大3回再試行します。送信後はコミットのタグを GHCR から読み直し、送信時のダイジェストと一致した場合だけ成功とします。読み取り時の一時的なエラーは照会のみ再試行します。

認証・権限エラーやダイジェストの不一致は再試行せず停止します。失敗時は Actions の公開ステップのログを確認し、原因が解消してから失敗したジョブを再実行してください。本番への反映は引き続き手動で開始します。

### サーバーの初回設定

対象は `/home/<ユーザー名>/resonite-discord-role-sync` にある稼働中の Bot です。新規環境では先に下記のセットアップを行い、Discord と Resonite の接続を確認してください。Python 3.10 以上、systemd、Docker Compose v2、一般ユーザーでの Docker 操作、公開 GHCR パッケージが必要です。サーバーへ SSH 秘密鍵や GitHub の認証情報を追加する必要はありません。

最初の `production` を登録したあと、確認済みの `deploy/` をサーバーのプロジェクト直下に配置し、Bot の管理ユーザーで実行します。

```sh
cd ~/resonite-discord-role-sync
python3 deploy/update.py check
python3 deploy/update.py
sudo install -m 644 deploy/role-sync-update@.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now "role-sync-update@$USER.timer"
```

更新時はイメージをダイジェストで取得し、通信とデータマウントを無効にして非 root 起動を確認します。Bot を停止してから SQLite と旧 Compose を `backups/releases/` に保存し、整合性を検証します。`compose.yaml` の `build: .` はダイジェスト固定の `image:` に置き換わります。`.env`、`compose.override.yaml` と `data/` は維持します。サーバーでの `git pull` による上書きは避け、更新スクリプトや unit の変更時は別途配置してください。

### 稼働確認と復旧

```sh
sudo journalctl -u "role-sync-update@$USER.service" -n 30 --no-pager
docker compose ps
docker compose config --images
```

起動後90秒以内に Discord、SignalR、セッション延長の成功を確認し、再起動や警告、SQLite の異常があれば旧版へ戻します。失敗したダイジェストの自動再適用は停止します。原因を解消して同じ版を試す場合は `python3 deploy/update.py retry`、直前の成功版に戻す場合は `python3 deploy/update.py rollback` を使います。更新処理の試験は `python3 -m unittest discover -s deploy -v` で実行できます。

旧イメージは復旧用に残してください。切り戻しでは最新の同意情報を維持するため DB を巻き戻しません。互換性のない DB 変更は個別の移行計画が必要です。バックアップには個人情報が含まれるため、アクセス制限と保存期間を管理してください。

## OCI での新規セットアップ（初回のローカルビルド）

1. bot と applications.commands のスコープで専用の Discord アプリを対象サーバーに招待します。サーバー ID の入力は不要です。Bot には「ロールの管理」を付与し、管理者権限は付与しません。Gateway を使うため Interactions Endpoint URL は空欄にします。
2. 表示用ロールはBot が自動作成します。事前のロール作成や ID の指定は不要です。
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

[Resonite Wiki](https://wiki.resonite.com/API#Authentication) によると rememberMe の期限は30日です。Bot は起動時と延長成功から約12時間後に [PATCH /userSessions](https://github.com/Lexevolution/mvcontact-bot/blob/main/index.js) を呼び、有効なセッションを延長します。通信障害時は1分から最大1時間まで間隔を延ばして再試行し、429 の Retry-After も尊重します。この API は非公式のため、実際の期限延長は運用時に確認してください。

失効・取り消し済みのセッションを再発行する機能はありません。401/403 の場合はログに再ログインが必要な旨が出ます。次のコマンドで再取得します。

```sh
docker compose run --rm bot node src/login.ts
docker compose restart bot
```

環境変数 RESONITE_SESSION_TOKEN を設定した場合はファイルより優先されます。.env を変えた場合は docker compose up -d --force-recreate を使います。

## Discord サーバーの自動選択

Bot は Discord の参加先を確認し、初回は参加先が1件になった時点でコマンドを登録します。招待前に起動してもそのまま待機します。複数のサーバーに参加済みなら、対象の1件だけに絞ると再起動せずに処理を開始します。

同期先は SQLite に保存します。以後は他のサーバーに招待されても、保存済みのサーバーだけで動作します。そのサーバーから退出すると再招待まで待機します。別のサーバーで運用する場合は、登録情報を引き継がないよう新しい data ディレクトリを使ってください。

旧版から更新すると、保存済みの表示ロールから同期先を引き継ぎます。登録情報があっても同期先を特定できない場合は、別のサーバーへの誤反映を防ぐため起動を停止します。

## 表示用ロール

起動後の最初の同期時に Bot が `Resonite Online` と `Resonite Offline` を作成します。登録者がいなくても作成します。ロールには権限を付けず、メンションとメンバー一覧での別表示はオフにします。

- サーバーごとに作成したロールの ID を SQLite に保存します。再起動やロール名の変更後も同じロールを使い、削除されたロールは次の同期で再作成します。
- 表示用ロールは Bot のロールより下に置き、権限の付与、チャンネルの権限上書き、外部サービスのアクセス制御には使わないでください。編集できない場合や権限・上書きがある場合はロール同期を停止します。
- 作成予定の名前と同じロールがすでにあり、保存済みの ID と一致しない場合は作成と同期を見送ります。既存ロールの用途を確認して名前を変更すると、次の同期で再試行します。
- 旧版の `DISCORD_ONLINE_ROLE_ID` と `DISCORD_OFFLINE_ROLE_ID` は廃止しました。旧ロールとそのメンバーへの割り当ては自動で削除されません。移行時は旧ロールの表示が残らないようにしてください。

## 自己登録と動作テスト

自分の Resonite アカウントを次のどちらか一方で指定します。

- ユーザー名で登録する場合は `/enable username:Alice`
- U-ID で登録する場合は `/enable id:U-...`

ユーザー名は前後の空白を除き、大文字・小文字を含めて完全一致で照合します。見つからない場合や照会に失敗した場合は申請を送りません。登録後は取得した U-ID で同期するため、ユーザー名を変えても再登録は不要です。

コマンドを実行した Discord アカウントに登録されます。管理者による事前登録は不要です。Resonite ユーザー名、Discord との紐付け、状態は他のメンバーにも見え、変更履歴が Discord の監査ログに残る場合があります。

ユーザー名と U-ID は自己申告です。Bot は入力した人がその Resonite アカウントを所有しているか確認しません。他人の未登録のユーザー名や U-ID を入力すると、その人へのフレンド申請や状態の公開につながる可能性があります。表示用ロールを本人確認には使わないでください。

起動すると表示用ロールの作成と登録済みメンバーの同期が始まります。動作確認にはテスト用サーバーを使ってください。

- コマンドの返信は実行者だけに見える Embed です。通常の返信には「Resoniteユーザー」として名前を表示します。新規申請時と申請済みの場合は、承認する相手が分かるように Bot の Resonite ユーザー名を案内します。名前の取得に失敗しても U-ID は表示しません。
- `/list` はサーバーの一般メンバーも利用できます。同期を有効にした相互フレンドの Resonite ユーザー名と対応する Discord メンバーを、状態ごとに「🟢 Alice（@アリス）」の形式で実行者だけに表示します。メンション通知は送りません。オンライン、オフライン、未確認の順で10人ずつ表示します。一覧の下の「前へ」「次へ」で同じメッセージを更新します。先頭と末尾では移動できない方向のボタンが無効になります。`/list page:2` で直接ページを開くこともできます。操作時に人数や状態が変わると並び順を再計算し、存在しないページは最終ページに調整します。申請待ち、同期停止中、直近3分以内にサーバー在籍を確認できなかった人は表示しません。
- `/status` でResoniteユーザー、ステータス、最終同期を確認できます。最終同期は、起動後にオンライン・オフラインの判定と Discord のロールが一致することを最後に確認した時刻です。変更が不要だった場合も含みます。
- `/enable` を実行すると、指定したアカウントに専用アカウントから申請します。既に送信済みなら再送せず、相手からの申請があれば承認します。相互フレンドなら追加操作はありません。ブロック・無視中や不明な関係には送信しません。申請に失敗した場合、登録は変更されません。
- 別の Discord アカウントに登録済みの U-ID は同期停止中でも使えません。自分の登録先を変更する場合は `/disable` の後に新しいユーザー名または U-ID で `/enable` を実行します。変更に成功すると以前の U-ID は登録から外れます。
- 申請を受け取った本人が Resonite で承認すると、次の連絡先取得時（通常約10分以内）に同期対象になります。承認待ちの間はロールを付与しません。申請結果が不明な場合は1分以上待ってから再度 `/enable` を実行します。再起動・同期処理からの自動再申請はありません。
- 本人が `/disable` を実行すると同期を停止します。通常運転時は次の処理で両ロールを外します。ID の対応表、送信済みの申請、既存のフレンド関係は残ります。
- テスト用メンバーで起動時の状態、ログイン、離席、Invisible、ログアウト、再起動後の状態を `/status` とログで確認します。停止する前に必要な解除を済ませてください。

## 同期と障害時の動作

[SignalR](https://wiki.resonite.com/API#SignalR) の WebSocket 接続で `ReceiveStatusUpdate` を受信し、オンライン・オフラインの判定が変わると通常は約2秒以内に Discord のロールの差分確認を開始します。同じ判定の通知は受信時刻を更新し、ロールの再確認は行いません。通知のたびに Resonite へ再照会することはありません。

起動・再接続時と約10分ごとに連絡先一覧を1回取得し、同期が有効な相互フレンドごとに [RequestStatus(userId, true)](https://github.com/Reso-Net/ResoNet-Lib/blob/main/src/client.js) を1回呼びます。新規登録やフレンド申請時には連絡先を再確認し、まだ照会していない相互フレンドだけに状態を要求します。Discord の在籍・ロール確認と診断ログの集計は引き続き約1分ごとです。

- Online / Sociable / Away / Busy はオンライン、Offline / Invisible はオフラインです。定期照会の間は最後の判定を維持し、新しい通知を優先します。
- ログアウト時に通知が届かない場合は、次の状態要求が成功してから15秒待ちます。要求開始からその間に対象者の通知が一度も届かなければ、オフラインと推定します。起動直後は通常約15秒、運転中はログアウトから最長で約10分＋15秒が目安です。
- 通知配信だけが止まった場合もオフラインと推定する可能性があります。`/debug` には推定であることを表示します。切断、要求失敗、対象者の未対応・不正な通知で推定をリセットします。次の照会が遅れて状態を更新できない場合、最後の有効な通知（推定時は最後の成功した要求）から11分30秒を超えると状態不明に戻します。
- 状態不明時は約5分表示を維持し、復旧しなければ両ロールを解除します。相互フレンド解除を検出した場合は猶予を置きません。Bot 停止中や Discord 障害中は表示が残ることがあります。
- 再接続は5秒から最大5分の間隔で再試行します。失敗が続く場合は認証期限、通信、権限を確認してください。メンバーへのロールの付与・解除は Bot が作成した表示用ロールだけが対象です。
- data/bot.sqlite にはサーバーと表示用ロールの ID、ユーザー ID の対応と同意フラグを保存します。ワールドやプレゼンス履歴は保存しません。バックアップや削除時は Bot を停止し、トークンと個人情報の扱いに注意してください。

### 状態不明（hold / clear）の調査

Discord の「管理者」権限を持つ人だけが `/debug member:@対象者` を使えます。省略時は管理者自身が対象です。対象の Resonite ユーザー名と U-ID を併記し、同期中の相互フレンドについては最後の状態要求、有効な通知の受信時刻、状態不明の理由、解除予定時刻を確認できます。時刻は Discord の端末のタイムゾーンで表示されます。個別の診断情報はメモリ上だけに保持し、同期停止、相互フレンド解除の検出、Bot 再起動で消去します。

1. Resonite でオンラインの間に `/debug member:@対象者` を確認します。
2. ログアウトした時刻を控え、直後と次の定期照会の約20秒後に再確認します。再ログイン時も状態が戻るか確認します。調査中に再登録する必要はありません。
3. サーバーで同じ時間帯のログを確認します。状態不明が5分以上続くと両ロールを外す判定になります。実際のロール操作の成否は別途確認してください。

```sh
docker compose logs --no-log-prefix --since 30m bot | grep -E 'Presence diagnostics|SignalR|Contacts unavailable|Resonite sync failed|Member sync failed'
```

約1分ごとの `Presence diagnostics` は全体の集計です。個人の ID、名前、オンライン・オフラインの値、受信内容はログに含めません。

| 項目 | 意味 |
| --- | --- |
| `watched` | 監視対象の人数 |
| `sent` / `sendFailed` | SignalR が状態要求を正常に処理した回数と、タイムアウトを含む失敗数 |
| `valid` / `unsupported` | 監視対象の相互フレンドから届いた判定可能な通知数と、未対応の状態値を含む通知数 |
| `malformed` | 形式を検証できなかった通知数。監視対象外も含みます |
| `expired` | 状態の保持期限（11分30秒）が切れた件数 |
| `hold` / `clear` | 判定時に状態不明になった人のうち、集計時点で5分の猶予内の人数と猶予を過ぎた人数 |

定期照会は約10分ごとなので、照会のない分は `sent=0` が正常です。`valid` は要求の有無にかかわらず増えます。要求と通知は一対一に対応せず、集計区間をまたぐ場合もあります。複数の区間と管理者の `/debug` を照合してください。

## 開発

Node.js 24 で `npm ci`、`npm run check`、`npm test`。テストは実アカウントを使用しません。Docker ビルド時も型チェックとテストを実行します。

### Resonite 内部ライブラリ

アプリからは `src/resonite/index.ts` を経由して利用します。ライブラリは Discord、SQLite、環境変数やファイルに依存しません。ログイン画面とトークンの保存は `src/login.ts`、同意と登録の管理は `src/registration.ts`、表示ロールの判断は `src/policy.ts` が担当します。

- `createSession({ userId, username, password, secretMachineId, totp })` はログイン先の U-ID を照合してトークンを返します。`totp` は省略できます。
- `resolveUsername(name)` は完全一致したユーザーの U-ID を返します。該当者がいなければ `undefined` を返し、通信障害時は例外を投げます。
- `createResoniteClient({ userId, token, log, onChange })` は既存のセッションの延長を開始します。呼び出し側は定期的に `client.refresh(ids)` に監視対象の U-ID 一覧を渡します。初回に SignalR へ接続し、以降の再接続と取得間隔は内部で管理します。
- `onChange` 通知時は `client.getPresence(id)` で相互フレンド判定の `mutual` とオンライン状態の `state` を取得できます。どちらも未確認なら `undefined` です。
- `client.requestFriend(id, active)` は明示的な同意を得たときだけ呼びます。`active` は送信直前に同意が有効かを返す関数です。
- 監視を解除するときは `client.forget(id)` でキャッシュを破棄し、次回以降の `refresh` からその ID を除きます。終了時は `await client.stop()` で接続とセッション延長タイマーを停止します。
