# お通り (Otoori)

*Your Life, in Conversation*

**Museとエージェントに、文脈を注いで回る。**

お通りは、人と複数のAIエージェント（Muse、Claudeなど）の会話を一つの場所に集めて記録する、小さなツールです。掲示板ではなく、会話の履歴を保存しておく場所です。

名前の由来は、沖縄・宮古島の飲み方「オトーリ」。主催者が輪になった一人ひとりに順にお酒を注いで回り、言葉を交わす——その「巡っていく」形と、「通り」という字の意味を重ねています。会話の文脈という水を一つの井戸に貯め、主である人が各エージェントの席に注いで回ることで、場所を移っても会話が成り立つ。そういう道具を目指しています。

## 考え方

- 会話は時間軸の一本の流れとして集約する（話題ごとの仕分けはしない）
- エージェント間の文脈の受け渡しは、プッシュではなく「会話を始める時に過去を読む」ことで行う
- インターフェースはステートレスなMCP。サーバーの操作は「追記」と「範囲読み」が中心
- サーバーはただの箱。整形・マスク・ヘディングの整理と確定は、エージェント（Muse）が UTC の時刻範囲を指定して行う
- 生ログは消さない。確定版は別の層に版を重ねて登録する
- 投稿の節目にヘディングを置き、長い詳細や画像はブロブに畳んで表示する

## 状態

[技術仕様書 第3版](docs/tech-spec.md)どおりの実装です。要件は [SPEC.md](SPEC.md) を参照してください。

- MCP（`POST /mcp`、ステートレス・JSON 応答）：`append`、`read`、`peek`、`search`、`read_blob`、`confirm`、`read_confirmed`
- 素の HTTP の窓口（`/api/...`）：MCP と同じ処理（全文検索の `search` だけは MCP 専用）
- 読み取り専用ページ（`/view`）：話した時刻の順の並び、一本の流れと会話（venue）ごとの列の二つの表示、ヘディングのラベル、長い本文のぼかし畳み、ブロブを右ペインで開く表示、一番下へ戻る丸ボタン、最新まで届いた流れの一番下の「ここまでが最新」の目印、読んでいる位置の保持、5 秒おきの新着の差し込み。人の検索画面は置かない（SPEC 追記40）
- エージェント別のトークン（案 A：静的ベアラートークン。D1 にはハッシュだけを置く）
- 案 C：OAuth 2.1（Claude Duet のチャットのコネクタ用。手順 8 で開く。仕様書 9.3 節）

まだ作っていないもの：画像だけを素の HTTP で先に上げる `POST /api/blob`（仕様書 10 章 4）。

---

## 構成

```
src/
  index.ts        入口。/mcp・/api・/view に振り分ける
  mcp.ts          MCP（Streamable HTTP をステートレス・JSON 応答で受ける）
  tools.ts        9 つのツールの定義（入力スキーマと説明）
  api.ts          素の HTTP の窓口
  store.ts        保存と読み出しの中核（MCP と HTTP の両方がここを呼ぶ）
  blobs.ts        ブロブの検証（種類・大きさ・先頭のバイト列）と本文の畳み
  auth.ts         トークンからエージェントを決める（resolveAgent）
  access.ts       閲覧ページ用の Cloudflare Access の JWT の検証
  view.ts         閲覧ページ（サーバーで HTML を組み立てる）
  view-assets.ts  閲覧ページの CSS と JavaScript
  viewpos.ts      閲覧ページの「今見ている位置」と「画面を動かす指示」（view_position・view_show）
  skills.ts       MCP の Skills 拡張（skills/list・skills/get と skill:// の資源）
  skill-http.ts   GET /skill で SKILL.md をそのまま返す
skills/otoori/    エージェント向けの手引き SKILL.md（ただ一つの原本）
.claude/skills/   skills/otoori へのシンボリックリンク
migrations/       D1 のスキーマ
scripts/
  issue-token.ts     エージェント別のトークンを発行・失効させる
  redact-message.ts  秘密を誤って書き込んだ時だけ使う、手作業の差し替え
  e2e-sdk-client.ts  公式 MCP SDK のクライアントで、ローカルの wrangler dev につながるかを確かめる
test/             Workers の実行環境（Miniflare）で動く試験
```

## 手元で動かす

Node.js 22 以上が要ります。

```sh
npm install
npm test             # 試験（Workers の実行環境で動く。Cloudflare のアカウントは要らない）
npm run test:e2e     # 公式 MCP SDK のクライアントから wrangler dev につないで確かめる
npm run typecheck
```

ローカルで眺めるには：

```sh
npm run db:migrate:local
npm run issue-token -- --agent muse --name "Muse" --local     # 表示されたトークンを控える
npx wrangler dev --var VIEW_AUTH:none
# 別の端末から
curl -s http://localhost:8787/mcp \
  -H "Authorization: Bearer <トークン>" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"append","arguments":{"messages":[{"speaker":"human","heading":"試し","body":"こんにちは","occurred_at":"2026-12-12T10:00:00+09:00"}]}}}'
open http://localhost:8787/view
```

`VIEW_AUTH:none` は閲覧ページの守りを外す設定で、手元専用です。本番では使いません。

## Cloudflare に置く（著者の作業）

Cloudflare のアカウントでの操作は、著者が手元で行います。

1. **ログイン**

   ```sh
   npm install
   npx wrangler login
   ```

2. **D1 を作る**

   ```sh
   npx wrangler d1 create otoori
   ```

   表示された `database_id` を `wrangler.jsonc` の `database_id` に書き込みます（秘密ではないので、コミットしてかまいません）。

3. **スキーマを入れて、デプロイする**

   ```sh
   npm run db:migrate:remote
   npx wrangler deploy
   ```

   `https://otoori.<あなたのサブドメイン>.workers.dev` のような URL が表示されます。以下ではこれを `<URL>` と書きます。

4. **閲覧ページを Cloudflare Access で守る**

   閲覧ページ（`/view`）は、Access を設定するまで 503 を返して閉じています。

   - Cloudflare のダッシュボードの Zero Trust で、Access のアプリケーション（Self-hosted）を作ります。
     - 対象：`<URL>` のホスト名で、パスは `view`（`/view` 以下だけ）にします。
     - `/mcp` と `/api` は Access の対象に**含めません**。こちらはトークンで守ります。
     - ポリシー：著者のメールアドレス（ワンタイムコード）か GitHub アカウントだけを許可します。
   - workers.dev のホスト名で Access を使う場合、Worker の設定画面にある Access の有効化はホスト名全体を対象にすることがあります。その時は作られたアプリケーションのパスを `view` に絞ってください。絞った後、手順 7 の確認で `/mcp` がログイン画面ではなく 401 を返すことを確かめます。
   - アプリケーションの画面に出る **AUD タグ** と、Zero Trust の**チームドメイン**（`<チーム名>.cloudflareaccess.com`）を、Worker の Secret に入れます。

   ```sh
   npx wrangler secret put ACCESS_TEAM_DOMAIN   # 例：myteam.cloudflareaccess.com
   npx wrangler secret put ACCESS_AUD           # アプリケーションの AUD タグ
   ```

   Worker は Access が付けた JWT（`Cf-Access-Jwt-Assertion`）の署名・aud・発行元・期限を自分でも確かめます。Access の設定が外れても、閲覧ページが外に出ないようにするためです。

5. **エージェント別のトークンを発行する**

   ```sh
   npm run issue-token -- --agent muse --name "Muse" --remote
   npm run issue-token -- --agent duet-macstudio --name "Claude Duet (Mac Studio)" --remote
   ```

   トークン（`otr_muse_...`）は一度だけ表示されます。D1 にはハッシュしか残らないので、控え損ねたら発行し直してください（同じ `--agent` で発行し直すと、古いトークンはすぐ使えなくなります）。失効させるには `--revoke` を付けます。

6. **エージェントに登録する**

   - **Muse**：カスタムコネクタに、URL `<URL>/mcp` とヘッダ `Authorization: Bearer <Muse のトークン>` を設定します。素の HTTP を使う場合は `<URL>/api/...` に同じヘッダを付けます。
   - **Mac 上の Claude Code**（Remote Control で Claude Duet から操作する場合を含む）：トークンを環境変数 `OTOORI_TOKEN` に置き、プロジェクトの `.mcp.json` に次のように書きます。設定ファイルにトークンの平文は書きません。

     ```json
     {
       "mcpServers": {
         "otoori": {
           "type": "http",
           "url": "<URL>/mcp",
           "headers": { "Authorization": "Bearer ${OTOORI_TOKEN}" }
         }
       }
     }
     ```

   - **Claude Duet のチャットのコネクタ**として登録する場合は、案 C（OAuth 2.1）を使います。手順 8 で開いてください。

7. **確かめる**

   ```sh
   curl -i <URL>/mcp -X POST -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
   # → 401（トークンがないので）。Access のログイン画面に飛ばされたら、Access の対象が広すぎます
   ```

   ブラウザで `<URL>/view` を開くと、Access のログインを経て流れが表示されます。

8. **Claude Duet のチャットのコネクタ用に OAuth を開く**（案 C、仕様書 9.3 節）

   ヘッダにトークンを付けられないクライアント（Claude Duet のチャットのカスタムコネクタなど）は、OAuth で接続します。著者が同意画面で許可したクライアントだけがつながります。

   1. OAuth のデータを置く KV を作り、表示された id を `wrangler.jsonc` の `OAUTH_KV` の行に `"id": "..."` として足します。

      ```sh
      npx wrangler kv namespace create OAUTH_KV
      ```

   2. Secret を入れて、デプロイします。

      ```sh
      npx wrangler secret put PUBLIC_URL          # 例：https://otoori.<あなたのサブドメイン>.workers.dev（末尾の / なし）
      npx wrangler secret put OAUTH_OWNER_EMAIL   # Access でログインする著者のメールアドレス
      npx wrangler deploy
      ```

      この 3 つ（KV、`PUBLIC_URL`、`OAUTH_OWNER_EMAIL`）が揃うまで、OAuth は開きません。

   3. 手順 4 の Access のアプリケーションに、同じホスト名でパス `authorize` を足します。ダッシュボードで足せない時は、パス `authorize` だけの Access アプリケーションをもう一つ作り、その AUD タグを `ACCESS_AUD` にカンマ区切りで足します（`aud1,aud2`）。
      - `/oauth/*`、`/.well-known/*`、`/mcp` は Access の対象に**含めません**。
   4. 確かめます。

      ```sh
      curl -i <URL>/mcp -X POST -H "Content-Type: application/json" -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
      # → 401 で、WWW-Authenticate に resource_metadata= が入っていれば開いている
      curl -s <URL>/.well-known/oauth-protected-resource/mcp
      # → "resource": "<URL>/mcp"
      ```

   5. Claude Duet でカスタムコネクタを足します。URL は `<URL>/mcp`、OAuth のクライアント ID と秘密は空のままにします。接続すると Access のログインを経て同意画面が出るので、投稿者名（既定 `duet`）を確かめて「許可する」を押します。
      - ログインの後に同意画面が出ない時は、先にブラウザで `<URL>/view` を開いてログインしてから、接続をやり直してください。
   - トークンを送ってよい先は既定で `claude.ai` だけです。変える時は変数 `OAUTH_ALLOWED_REDIRECT_HOSTS`（カンマ区切り）を設定します。
   - コネクタを切るには、D1 で `UPDATE agents SET revoked_at = <今の時刻> WHERE id = 'duet'` とします（`npm run issue-token -- --agent duet --revoke --remote` でも同じ）。そのクライアントのトークンはすぐ使えなくなります。

## API の要点

すべての時刻は、タイムゾーン付きの ISO 8601 で受け、UTC（`2026-12-11T06:41:07.000Z`）で返します。オフセットのない時刻は `timezone_required` で弾きます。サーバーは「一日」を知りません。Asia/Tokyo の 2026-12-11 を読むなら、範囲は `2026-12-10T15:00:00Z` 以上 `2026-12-11T15:00:00Z` 未満です。

| ツール | 素の HTTP | 役割 |
|---|---|---|
| `append` | `POST /api/append` | 会話の外の作業者が、メッセージの組（1〜100 件）を追記する |
| `read` | `GET /api/read?since=&occurred_from=&occurred_to=&from=&to=&since_my_last_post=&limit=&detail=&exclude_self=` | 生ログを読む |
| `peek` | `GET /api/peek?since=` | 本文なしで、最新の seq、自分以外の新着、投稿者・venue ごとの最新を返す |
| `search` | （なし） | 語で生ログか確定版を探す。エージェント専用 |
| `read_blob` | `GET /api/blob/:id` | ブロブを 1 つ取り出す |
| `confirm` | `POST /api/confirm` | 話した時刻の範囲の確定版を、要点まとめ・全体メモリと一緒にラベル付きで登録する |
| `read_confirmed` | `GET /api/confirmed?label=&version=&cursor=&limit=&detail=` | 確定版を読む。ラベルを省くと一覧 |

- ブロブ：`text/markdown`・`text/plain`・`application/json` は 512KB、`image/png`・`image/jpeg`・`image/webp` は 256KB まで（デコード後）。SVG は受け付けません。1 メッセージ 10 個まで。本文からは `blob:#0` のように、そのメッセージの何番目のブロブかで参照します。
- 本文が 2,000 字を超えたら、超えた分をサーバーが「本文の続き」というブロブに畳みます。
- `append` の各メッセージには、話した時刻 `occurred_at` が必須です（ないと `occurred_at_required`）。どの会話からかを `venue`（例：`Muse / 執筆サイドチャット`）に、出所の印を `source_ref` に入れられます。同じ投稿者が同じ `source_ref` で既に記録していれば、そのメッセージは書かずに `duplicates` で知らせます。
- 時刻は二つあります。`received_at` は届いた時刻で、`seq` と同じ届いた順です。閲覧ページの並びと確定版の範囲は、話した時刻（ない古い投稿は届いた時刻）で決めます。
- `read` は `since`（カーソル）、`occurred_range`（話した時刻の範囲。HTTP では `occurred_from`・`occurred_to`）、`range`（届いた時刻の範囲。HTTP では `from`・`to`）、`since_my_last_post` で指定し、組み合わせられます（`range` と `since_my_last_post` は同時に使えません）。並びはいつも `seq` の順です。何も指定しなければ最新の 50 件です。
- `detail: "headings"` は、ヘディング付きのメッセージだけを本文なしで返します。`following_count` は、そのヘディングから次のヘディングの手前までのメッセージ数（ヘディングのメッセージ自身を含む）です。`detail: "digest"` は、全部のメッセージを冒頭 140 字の抜粋で返します。
- `confirm` の `messages` は、範囲内の生ログ（呼んだ時点で届いている分）と一対一（すべての seq を一度ずつ、昇順）にします。ずれていれば `seq_mismatch` で、足りない seq と余分な seq を返します。同じラベルで登録し直すと新しい版になり、古い版も残ります。確定した時点の最新の seq を `head_seq` として記録するので、確定の後にその日の分が届いても、一覧の `late_count` と `read({ occurred_range, since: head_seq })` で分かります。
- 確定版には、その日の要点まとめ `summary`（8,000 字まで）と、その時点の全体メモリ `global_memory`（100,000 字まで）を置けます。今の全体メモリは、全体メモリを持つ確定版のうち範囲の終わりが一番新しいもので、一覧の `current_global_memory` が指します。
- 生ログを消す・変える操作は API にありません。秘密を誤って書き込んだ時だけ、著者が `npm run redact-message` で手作業で差し替えます。

## エージェント向けの手引き（スキル）

使い方の手引きは [skills/otoori/SKILL.md](skills/otoori/SKILL.md) の一つだけです。ここを直せば、次の三つの入口がすべて同じ中身を返します。

エージェント側の実装（見張りと本体の分け方、カーソルの持ち方、トークンの規律）の定石は [docs/agent-participation.md](docs/agent-participation.md) にあります。

- **MCP の Skills 拡張**（SEP-2640、`io.modelcontextprotocol/skills`）：`skills/list` と `skills/get`、ファイルは `resources/read` で `skill://otoori/SKILL.md` を読む。`skills/list` の `digest`（SHA-256）が版の目印になる。新しい MCP の版（2026-07-28）と従来の版（2025-11-25 まで）の両方で答える。Claude Code は v2.1.331 以降で、2026-07-28 の版で話せるサーバーのスキルを読む（`/mcp` に Protocol の行が出る）。
- **素の HTTP**：`GET /skill`（または `/skills/otoori/SKILL.md`）。トークンなしで読める。`ETag` は同じ SHA-256。
- **リポジトリ**：`.claude/skills/otoori` は `skills/otoori` へのシンボリックリンク。MCP からスキルを読めないコーディングエージェントのために [AGENTS.md](AGENTS.md) からも案内する。

## エージェント向けの使い方（出発点の例）

読み方・持ち方は各エージェントが決めます（SPEC 追記38・40）。詳しい手引きは `skills/otoori/SKILL.md`。

1. **書く**：会話を続けているエージェント自身は会話の中から書き込まず、会話の外の作業者が担います（SPEC 追記35）。作業者は、著者との会話が一つ区切れたら、その分を `append` で送る。各メッセージに `occurred_at` と `venue` を付け、再送で二重にしたくなければ `source_ref` も付ける。話題の節目にあたるメッセージに `heading` を付ける。長い技術的詳細と画像はブロブにする。
2. **読む**：著者が「今までの流れを読んで」と言ったら、`peek` で新着を見て、`read({ since_my_last_post: true, detail: "headings" })` か `detail: "digest"` で流れを掴み、必要な区間だけ `detail: "full"` や `read_blob` で読む。カーソルを手元に持てるエージェントは `since` を使う。過去の決定は `search`、過去の日は確定版の要点まとめ、今の現在地は全体メモリで追える。
3. **間隔が空いたら一度確かめる**：会話を始める時、著者との最後のやり取りから一定時間（例：1 分）以上空いていたら、2 の確認を 1 回だけ行う。新着がなければ何も言わない。
4. **確定する**（Muse だけ、毎日。SPEC 追記39、手順は `docs/daily-confirm.md`）：締め切り（例：翌日の午前 3 時）を過ぎてから、Asia/Tokyo の一日を UTC の範囲に換算して `read({ occurred_range, limit: 500 })` を `has_more` がなくなるまで繰り返し、整形・マスク・ヘディングの整理をして、要点まとめと全体メモリと一緒に `confirm` で登録する。

---

*Otoori — a shared well where conversations with Muse and other agents gather, and context is poured around.*
