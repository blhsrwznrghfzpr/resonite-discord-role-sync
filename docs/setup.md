# セットアップ

Linux ホストで [Docker Compose](../compose.yaml) を使い、Bot を初めて起動する手順です。既存の環境を更新する場合は [本番の更新と復旧](deployment.md) を参照してください。

## アカウントと権限

- **Discord** — 専用アプリを作り、`bot` と `applications.commands` のスコープで対象サーバーに招待します。Bot には「ロールの管理」を付与し、「管理者」は付与しません。Discord Gateway を使うので Interactions Endpoint URL は空欄にします。
- **Resonite** — Bot 専用アカウントの U-ID を確認します。利用者とのフレンド登録は、後から Discord の `/enable` で行えます。
- **ホスト** — Git と Docker Compose v2 が必要です。Bot は外向きに接続するため、公開ポートは不要です。

## 初回起動

新規のディレクトリで実行します。別のサーバーの `data/` を流用すると登録情報や同期先も引き継がれます。

```sh
git clone https://github.com/blhsrwznrghfzpr/resonite-discord-role-sync.git
cd resonite-discord-role-sync
umask 077
cp .env.example .env
sudo install -d -m 700 -o 1000 -g 1000 data
```

作成した `.env` に次の2項目を設定します。

| 変数 | 値 |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Discord アプリの Bot トークン |
| `RESONITE_USER_ID` | Bot 専用の Resonite アカウントの U-ID |

```sh
docker compose build
docker compose run --rm bot node src/login.ts
docker compose up -d
docker compose logs -f bot
```

ログイン画面で専用アカウントのユーザー名、パスワード、必要に応じて TOTP を入力します。入力内容は画面に表示されません。パスワードや TOTP は保存しません。

ログに `Discord ready`、`SignalR connected`、`Resonite session extended` が出たら、Discord で `/status` を実行します。未登録の場合は登録方法が表示されます。

## 同期先とロール

初回は Bot の参加先が1件になった時点で同期先を決め、SQLite に保存します。参加先が0件または複数の場合は、対象サーバーだけに参加させると待機を終了します。その後は保存したサーバーでのみ動作し、退出した場合は再招待を待ちます。

最初の同期で Bot が `Resonite Online` と `Resonite Offline` を自動作成します。サーバー ID やロール ID の入力は不要です。表示用ロールは Bot のロールより下に置き、権限やチャンネルの権限上書きを設定しないでください。

旧版からの移行時は保存済みの表示ロールから同期先を判定します。登録情報があるのに同期先を特定できない場合は起動が止まります。旧設定の `DISCORD_ONLINE_ROLE_ID` と `DISCORD_OFFLINE_ROLE_ID` は廃止済みです。旧ロールとその割り当ては自動削除されません。

## 認証情報と再ログイン

`data/machine` と `data/token` にはマシン ID とセッショントークン、`data/bot.sqlite` には登録情報が入ります。`.env` と `data/` は公開せず、コンテナ内の UID 1000 に `data/` への書き込みを許可します。SELinux 環境で書き込めない場合はディレクトリのラベルも確認してください。

Bot は起動時と延長成功から約12時間後にセッション延長を試みます。通信障害時は1分から最大1時間まで間隔を延ばして再試行し、HTTP 429 の `Retry-After` も考慮します。失効したセッションは再発行できません。

`Resonite session rejected` が出た場合は、認証情報の取得元に合わせて対応します。

**通常のファイル認証**では、次のコマンドで再ログインし、Bot を再起動します。

```sh
docker compose run --rm bot node src/login.ts
docker compose restart bot
```

**環境変数での認証**では `RESONITE_SESSION_TOKEN` が `data/token` より優先されます。`.env` の値を更新し、`docker compose up -d --force-recreate` で設定を反映します。ファイル認証に戻す場合は、再ログインしてからこの変数を削除し、同じコマンドでコンテナを作り直します。

[利用方法](../README.md) · [同期の診断](knowledge.md) · [本番の更新と復旧](deployment.md)
