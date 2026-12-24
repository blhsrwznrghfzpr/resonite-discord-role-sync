# 本番の更新と復旧

Linux ARM64 向けのイメージを GitHub Container Registry（GHCR）から配信します。GitHub Actions が配信する版を指定し、サーバー側のタイマーがその版を適用します。

## 自動リリース

**`main` へのマージや直接の push で本番配信が始まります。** リリースしたい時間にマージしてください。ドキュメントだけの変更も対象です。

1. PR の作成・更新時は [Test](https://github.com/blhsrwznrghfzpr/resonite-discord-role-sync/actions/workflows/test.yml) が Python の単体テスト、Node.js 24 での型チェックと自動テストを実行します。Docker ビルドや公開は行いません。同じ PR に追加の push があると古いテストをキャンセルします。
2. `main` の更新時は [Release](https://github.com/blhsrwznrghfzpr/resonite-discord-role-sync/actions/workflows/release.yml) が ARM64 イメージをビルドし、テストと起動確認を経て `sha-<コミットSHA>` タグで GHCR に公開します。
3. 公開したイメージのダイジェストとリビジョンを検証し、対象コミットが最新の `main` と一致すれば、同じイメージに自動で `production` タグを付けます。更新が重なった場合は最新の `main` の実行結果を確認してください。
4. サーバー起動の約1分後にタグを確認し、以降は前回の確認処理が終了してから約30分後に再確認します。Actions の成功はタグの検証までを示します。実行サマリーのダイジェストを控え、サーバーで稼働版を確認してください。

### 稼働版の確認

Bot のディレクトリで実行します。

```sh
sudo journalctl -u "role-sync-update@$USER.service" -n 30 --no-pager
docker compose ps
docker compose config --images
docker compose logs --since 10m bot
```

更新ログの `Healthy` と Compose のイメージが、Actions で確認したダイジェストと一致することを確認します。`Restored` は旧版への切り戻しを示します。Bot が起動していてもロールが変わらない場合は [同期の診断](knowledge.md) を参照してください。

## 初回のみ行うタイマー設定

[セットアップ](setup.md) が完了し、最初の `production` タグが公開されている環境が対象です。付属の [systemd サービス](../deploy/role-sync-update@.service) は `/home/<ユーザー名>/resonite-discord-role-sync` を作業ディレクトリにします。

- Python 3.10 以上、systemd、Docker Compose v2 と、Docker を操作できる一般ユーザーが必要です。
- 公開 GHCR パッケージを利用します。サーバーに GitHub の認証情報や SSH 秘密鍵を追加する必要はありません。
- [deploy/](../deploy/) をプロジェクト直下に配置し、Bot の管理ユーザーで実行します。

```sh
cd ~/resonite-discord-role-sync
python3 deploy/update.py check
python3 deploy/update.py
sudo install -m 644 deploy/role-sync-update@.service deploy/role-sync-update@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now "role-sync-update@$USER.timer"
```

[更新スクリプト](../deploy/update.py) は `compose.yaml` の `build: .` をダイジェスト固定の `image:` に置き換えます。`.env`、`compose.override.yaml`、`data/` は維持します。サーバー上で `git pull` により Compose を上書きしないでください。更新スクリプトと systemd の設定ファイルはイメージ更新の対象外です。

## 既存の1分間隔のタイマーを変更する

イメージの更新ではタイマーは変わりません。旧版の標準設定を使用している場合は、Bot の管理ユーザーで次の操作を1回実行します。サーバーの再起動は不要です。

```sh
cd ~/resonite-discord-role-sync
sed -i 's/^OnUnitInactiveSec=60s$/OnUnitInactiveSec=30min/;s/every minute for/every 30 minutes for/' deploy/role-sync-update@.timer
sudo install -m 644 deploy/role-sync-update@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart "role-sync-update@$USER.timer"
systemctl show "role-sync-update@$USER.timer" -p TimersMonotonic
systemctl list-timers --all "role-sync-update@$USER.timer"
```

`OnBootSec` が `1min`、`OnUnitInactiveSec` が `30min` であることと、次回の実行予定を確認します。起動後1分以上経っている場合、タイマーの再起動直後に確認が走り、新版があれば適用されることがあります。

次の確認を待たずに最新版を適用するには `sudo systemctl start "role-sync-update@$USER.service"` を実行します。

## 失敗した場合

### イメージを公開できない

[公開処理](../deploy/publish.py) は `unknown blob` などの一時エラーで、同じイメージを10秒、30秒、60秒の間隔で最大3回再送します。送信後はコミットのタグを読み直し、ダイジェストが一致した場合のみ成功とします。読み取りの一時エラーでは照会だけを再試行します。

認証・権限エラーやダイジェスト不一致では停止します。Actions の公開ステップのログで原因を確認し、解消後に失敗したジョブを再実行します。

### サーバーに適用できない

更新前に、通信とデータマウントを無効にした環境で非 root 起動を確認します。更新時は旧 Compose を保存し、Bot を停止してから SQLite をバックアップして整合性を確認します。保存先は `backups/releases/` です。

更新後はイメージ、稼働状態、再起動回数、警告、SQLite の整合性を検査します。90秒以内に Discord、SignalR、セッション延長の成功を確認できない場合などは旧版に戻します。失敗したダイジェストの自動再適用は止まります。

| 目的 | コマンド |
| --- | --- |
| 稼働中の Bot を切り替えずに候補を事前確認 | `python3 deploy/update.py check` |
| 原因解消後、現在の配信対象を再適用 | `python3 deploy/update.py retry` |
| 直前の更新で保存した版に戻す | `python3 deploy/update.py rollback` |

復旧用の旧イメージを残してください。切り戻しでは最新の同意情報を維持するため SQLite を巻き戻しません。互換性のない DB 変更には別途移行計画が必要です。バックアップには個人情報が含まれるため、アクセス権と保存期間を管理してください。

[README](../README.md) · [セットアップ](setup.md) · [同期の診断](knowledge.md)
