# vfk-discord

ヴァンフォーレ甲府関連の Discord 自動化ジョブ集。1つの Cloudflare Worker（`src/`）の Cron Triggers で動かし、状態を D1 に置く。実行時の依存は無い。

| ジョブ | 内容 |
|---|---|
| ニュース通知 | 公式サイトのニュース（試合・チーム・その他）を Webhook で通知 |
| 試合日スレッド作成 | 公式戦当日の朝にテキストチャンネルへ `9/5 山形` 形式のスレッドを作成し、初回メッセージ（大会と節・対戦カード・キックオフ・会場）を投稿 |
| X 投稿通知 | 公式 X アカウント（[@vfk_official](https://x.com/vfk_official)）と応援団（[@HINCHADA_KOFU](https://x.com/HINCHADA_KOFU)）の新しい投稿を本文・画像付きの embed にして、アカウントごとの Webhook で送る（返信・リポストは除外、引用は送る） |

## スケジュール

Cron は UTC で動くので、JST の時刻を換算して `wrangler.jsonc` の `triggers.crons` と `src/index.ts` の `JOBS` に同じ式を書く。

| ジョブ | Cron（UTC） | JST |
|---|---|---|
| X 投稿通知 | `* * * * *` | 毎分 |
| ニュース通知 | `*/30 0-14,22-23 * * *` | 7:00〜23:30 の30分おき |
| 試合日スレッド作成 | `0 23 * * *` | 毎日 8:00（対象日は JST の当日） |

実行が重ならないよう、各ジョブは D1 の `leases` 表でリース（TTL 10分）を取ってから動く。取れなければその回は何もしない。
X 投稿通知は、開始から8分を過ぎたら残りの投稿を次の実行に回す。

ジョブを一時的に止めたいときは、`leases` 表に有効期限の先のリースを入れる（消せば再開する）:

```sh
pnpm wrangler d1 execute vfk-discord --remote --command \
    "INSERT INTO leases (name, holder, expires_at) VALUES ('x-posts', 'manual', $(( ($(date +%s) + 3600) * 1000 )))"
```

## 開発

Node.js 24（`mise.toml`）と pnpm を使う。

```sh
pnpm install
pnpm check   # wrangler types --check、tsc、biome、vitest（workerd 上で実行）、knip
```

`wrangler.jsonc` を変えたら `pnpm types` で `worker-configuration.d.ts` を作り直す。

### 動作確認

試合日スレッドは、ローカルで過去の日付を指定して動かせる（`.dev.vars` に secrets を書き、検証用チャンネルに向ける）:

```sh
pnpm wrangler dev --test-scheduled
# time は UTC の epoch 秒。2026-09-04T23:00Z は JST の 9/5 8:00
curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=0+23+*+*+*&time=$(date -j -u -f %Y-%m-%dT%H:%M 2026-09-04T23:00 +%s)"
```

本番のログは Cloudflare ダッシュボードの Workers Logs か `pnpm wrangler tail` で見る。

## 設定

`wrangler.jsonc` の `vars`:

| 変数 | 内容 |
|---|---|
| `X_ACCOUNTS` | X 投稿通知の対象。1件ごとに `username`・送り先 secret の名前 `webhook`（wrangler.jsonc の `secrets.required` にも足す）・任意で `userId`・`name`（投稿者名）・`iconUrl` |
| `DISCORD_MATCH_CHANNEL_ID` | 試合日スレッドを作るテキストチャンネル ID |
| `MATCH_CALENDAR_ICS_URL` | 試合日程の ICS（`https://www.jleague.jp/api/club-calendar/kofu/`） |

試合日スレッドは、試合の有無・対戦相手・キックオフを ICS で決める。
ICS には節が無く会場も略称（`ハワスタ`）なので、クラブ公式の日程ページ（`https://www.ventforet.jp/games`）から大会と節・スタジアム名を補う。
日程ページを取れない、または同じ日付と対戦相手の試合が無いときは warn ログを出し、ICS の情報だけで投稿する（1行目は `J2` だけ、会場は略称）。

secrets（`pnpm wrangler secret put <NAME>`）:

| 変数 | 内容 |
|---|---|
| `DISCORD_WEBHOOK_URL_MATCH` | 試合・イベントニュース用 Webhook URL |
| `DISCORD_WEBHOOK_URL_TEAM` | チームニュース用 Webhook URL |
| `DISCORD_WEBHOOK_URL_OTHER` | その他ニュース用 Webhook URL |
| `DISCORD_WEBHOOK_URL_X` | X 投稿（@vfk_official）用 Webhook URL |
| `DISCORD_WEBHOOK_URL_X_HINCHADA` | X 投稿（@HINCHADA_KOFU）用 Webhook URL |
| `DISCORD_BOT_TOKEN` | 試合日スレッド用の Bot トークン |
| `X_BEARER_TOKEN` | X API の Bearer Token |

## デプロイ

`main` への push で [.github/workflows/deploy-worker.yml](.github/workflows/deploy-worker.yml) が `pnpm check` を通してから、D1 のマイグレーションの適用とデプロイを行う。
GitHub の Secrets に `CLOUDFLARE_API_TOKEN`（Workers Scripts と D1 の編集権限）と `CLOUDFLARE_ACCOUNT_ID` が要る。
secrets はデプロイで上書きされず、`wrangler secret put` で入れた値が引き継がれる。

### 初回セットアップ

```sh
pnpm wrangler login
pnpm wrangler d1 create vfk-discord   # 出力の database_id を wrangler.jsonc に書く
pnpm wrangler d1 migrations apply vfk-discord --remote
# 6つの secrets を NAME=value 形式で書いたファイルを渡して初回デプロイする
pnpm wrangler deploy --secrets-file <path>
```

`secrets.required` があるので、Worker がまだ無い状態の `wrangler deploy` は secrets 未設定で失敗し、`wrangler secret put` も Worker が無いと通らない。
だから初回だけ `--secrets-file` で secrets ごとデプロイする。

## 冪等性

D1 の `cursors` 表に、ジョブごとの送信済みの最新 ID を置く（`news:MATCH` / `news:TEAM` / `news:OTHER` / `x:<user ID>`）。
`X_ACCOUNTS` で `userId` を省いたアカウントは、初回にユーザー名から user ID を引き（User read として $0.01）、`x-user:<username>` に保存して以後は引かない。
X 投稿通知のカーソルが空だと、初回の実行は最新の投稿 ID を記録するだけで送らない。アカウントを足したときも同じで、過去の投稿は流れない。
しかしニュース通知のカーソルが空だと一覧の全件を送るので、作り直すときは先に最新の ID を入れておく。
X 投稿通知は1件送るたびにカーソルを保存するので、送信に失敗したら次回はその投稿から再開する。

作成済みの試合日スレッドは `match_threads` 表（キー = `{YYYY-MM-DD}_{対戦相手}`）に記録し、あればスキップする。
再実行や同じ日の複数回の起動でも、スレッドは重複しない。

## Discord Bot の準備（試合日スレッド用）

Webhook ではテキストチャンネルにスレッドを作れないため Bot が必要。

1. [Discord Developer Portal](https://discord.com/developers/applications) でアプリと Bot を作成し、トークンを控える
2. サーバーに招待し、対象チャンネルで以下の権限を付与する:
   View Channel / Send Messages / Create Public Threads / Send Messages in Threads
3. 対象チャンネルの ID（開発者モードで右クリック → ID をコピー）を `DISCORD_MATCH_CHANNEL_ID` に設定する

## 試合日程の取得元

J リーグ公式のクラブ別カレンダー（ICS）を取得する。
件名は `[Ｊ２]:[A]VS今治 [キックオフ時間]14:05` の形式で、節の情報は含まれない。
会場は `アシさと` のような略称、キックオフ未定の試合は終日イベントになる。

`year` クエリを省略すると現在のシーズンが返る（`?year=2025` などで過去シーズンも取得できる）。
2026-27 シーズンは 2027 年 5 月まで。次シーズンの日程公開後に、省略時の返却が切り替わっているか確認する。

## X API

X API は従量課金で、課金はレスポンスで返ったリソースの数だけかかる。他アカウントの投稿（Post read）は1件 $0.005、
`expansions=attachments.media_keys` で取る画像・動画（Media）も別に1件 $0.005 かかる。
新着0件のリクエストは課金されないので、ポーリング間隔を縮めても費用は変わらない（Developer Console で、2231回のリクエストに対して課金は返った Post 57件・Media 56件だけだった）。
同じリソースは UTC の同じ日のうちなら再課金されない。@vfk_official の運用実績は1日7投稿前後で、月 $2 程度になる。
アカウントごとに毎分1回リクエストするので、アカウントを足すとリクエスト数は増えるが、費用はそのアカウントの投稿数の分だけ増える。
投稿者のユーザー情報は展開しない（User read は $0.01/件 かかるため、名前とアイコンは固定値を使う）。

1. [X Developer Console](https://console.x.com) でアプリを作り、クレジットを購入する。
   請求設定で課金サイクルごとの支出上限（例: $10）を設定しておく（上限に達するとリクエストがブロックされる）
2. アプリの Bearer Token を発行する
3. user ID を調べる（1回だけ。User read として $0.01 かかる。省けば初回の実行で自動で引く）:

   ```sh
   curl -s -H "Authorization: Bearer $X_BEARER_TOKEN" \
       https://api.x.com/2/users/by/username/vfk_official
   # {"data":{"id":"<この値を X_ACCOUNTS の userId に使う>", ...}}
   ```

Discord への表示:

- 1投稿は1メッセージになる（動画を添付するときは続けてもう1通送る）。embed には本文、投稿へのリンク（投稿者名がリンクになる）を入れる。本文の t.co は展開先の URL に置き換え、添付メディアを指す t.co は消す
- 画像は最大4枚。同じ `url` を持つ embed を並べると、Discord が1つのギャラリーにまとめて表示する
- 動画と GIF は、embed に動画を入れられない（webhook では `video` を設定できない）ので mp4 をファイルとして添付する。
  20 MiB（Discord の既定の添付上限）以下の variant のうち bit_rate が最大のものを選ぶ。
  収まる variant が無い・取得に失敗した・Discord に拒否されたときは、プレビュー画像を写真と同じギャラリーに大きく出し、本文の末尾に投稿へのリンクを付ける。
  添付は1投稿につき最初の動画1本だけで、2本目以降はプレビューとリンクになる
- 引用投稿は、引用した側の本文とリンクだけを出す。引用元の内容は展開しない（引用元を取得すると Post read が増えるため）。引用元が本文中の URL として含まれていれば、そのリンクとして残る
- 280字を超える長文投稿は、API の `text` に入っている範囲だけを出す。続きは投稿へのリンクから読む
