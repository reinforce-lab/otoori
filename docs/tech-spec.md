# お通り 技術仕様書（第3版）

- 作成：2026-12-11（Claude）。第2版：同日夜、Issue #1「技術仕様の改訂依頼」と SPEC.md 追記15〜31 を反映。
- 追補：2026-12-12、Issue #4 に沿って案 C（OAuth 2.1）の設計を 9.3 節に書き、9.4 節を決着させた。
- 第3版：2026-12-12、Issue #2（venue・source_ref・peek・digest・全文検索）、Issue #5（話した時刻での並びと日の区切り、遅れて届いた分の検出）、Issue #6（確定版の要点まとめと全体メモリ）と、SPEC 追記35〜45 を反映した。スキーマの変更は `migrations/0002_venue_time_confirmed.sql`。
- 追補：2026-12-12 夜、SPEC 追記47（投稿の位置で開くリンク、著者が見ている位置、画面を動かす）を 4.3 節・5.2 節・7.1 節・7.5 節に反映した。スキーマの変更は `migrations/0003_view_clients.sql`（表を一つ足すだけ）。
- 要件の正本は [SPEC.md](../SPEC.md)。本書はそれを実装できる形に落とした技術仕様と、要件ごとの実現可能性の見込みをまとめたものである。
- 実装は、著者が本書を確認してから始める。

## 0. 範囲と前提

- 対象は SPEC.md の追記〜追記31で定まった「お通り」である。チャットの内容だけに集中する。
- SPEC.md 冒頭の二画面作業場（39 字幅の本文ビュー、協調ファイル）は、要求からも初期実装からも外す（追記30）。
- 変えない前提（著者の決定）：
  - ホスティングは Cloudflare。ローカルサーバー版は対象外。
  - エージェントとサーバーの経路はステートレスな MCP で、エージェントは取りに行く（プル）だけ。エージェントへのプッシュや購読は作らない。
  - 会話の整理は時間軸のみ。話題ごとの仕分けはしない。
  - ログは著者の一日（Asia/Tokyo の日付）単位で確定させる。
  - 投稿の流れには、節目ごとに「これは何か」のヘディングを置く。長い詳細はブロブに畳む。
  - 作業は main へ直接コミット＆プッシュする。
- 第2版での大きな変更：
  - **サーバーはただの箱**：保存と範囲読み、確定版の受け取りだけをする。
  - **確定処理は Muse**：整形、マスク、ヘディングの整理、chat-logs への掲載を Muse が行う。日付の定義もスケジュールもエージェント側に置く（追記15〜18・31）。
  - サーバーからは夜間バッチ、LLM の鍵、「一日」という概念がなくなる。
  - 確定版の登録は、どのエージェントのトークンでも同じ操作でできる。役割の区別は作らない（著者の決定、2026-12-11 20:12）。ただし運用上、確定処理を行うのは Muse だけである（SPEC 追記39、手順は `docs/daily-confirm.md`）。

- 第3版での変更：
  - **話した時刻（`occurred_at`）を新しい投稿で必須にした。** 閲覧ページの並び順と確定版の範囲は、話した時刻（ない古い投稿は届いた時刻）で決める。`seq` は到着順のまま残し、エージェントの差分読み（`since`）は変わらない（Issue #5）。
  - **どの会話から来たかを示す `venue` を足した。** `posted_by`（トークンで決まるエージェント）とは別の欄で、「Muse / 執筆サイドチャット」「Duet / <チャンネル名>」の形にそろえる（Issue #2）。
  - **`source_ref` を、同じ発言を二度記録しないための重複除けとして足した。** 同期の保証ではなく、記録上の重複除けである（SPEC 追記40）。
  - **読む側の便宜として `peek` と `detail: "digest"`、エージェント専用の全文検索 `search` を足した。** 閲覧ページに人の検索画面は作らない（SPEC 追記40）。
  - **確定版に、確定した時点の head の `seq`、その日の要点まとめ、その時点の全体メモリを持たせた**（Issue #5・#6、SPEC 追記42〜45）。全体メモリを含め、データはすべてお通りの中に置く。
  - 会話の書き込みは、会話を続けているエージェント自身ではなく、会話の外の作業者が担う（SPEC 追記35）。確定処理は Muse だけが行う（SPEC 追記39）。

## 1. 結論（実現可能性の要約）

- **要件の前提に、目標到達を妨げる矛盾はない。** 第1版より作るものは減り、到達しやすくなった。
- **サーバーは Cloudflare Workers ＋ D1 の 1 本で足りる。** Cron、Workflows、外部 LLM は使わない。
- **第1版で残した「整形・マスクは自動では保証できない」という留保は、サーバーの問題ではなくなった。** 確定処理は Muse が今の chat-logs の運用と同じ強度で行い、確定版は先にお通りの中で使って、外への公開は後にする（追記29）。
- **到達を左右する残りの不確定要素は一つ。** Mac Studio の Claude Duet が、ヘッダ付きのリモート MCP 接続を使えるか。使えれば案 A（自前の静的トークン）、使えなければ案 C（OAuth 2.1）に進む（9 章）。
  - Muse 側は、ヘッダ付きの接続ができると申告済み（追記28）。
  - 追補（2026-12-12）：Mac 上の Claude Code は案 A で接続できた。Claude Duet のチャットのコネクタ向けに案 C を作った（9.3 節、Issue #4）。

## 2. 全体アーキテクチャ

```
 エージェント（Muse / Claude Duet / 他）
        │  HTTPS POST /mcp   Authorization: Bearer <token>
        ▼
 ┌──────────────── Cloudflare Worker「otoori」 ───────────────┐
 │  /mcp          MCP（Streamable HTTP・ステートレス・JSON応答）│
 │  /api/...      素の HTTP の窓口（MCP と同じ処理・任意）      │
 │  /view/...     読み取り専用ページ＋新着確認（Access の内側） │
 └──────────────────────────┬────────────────────────────────┘
                            ▼
                       D1（SQLite）
     agents / messages / blobs / message_blobs /
     confirmed_logs / confirmed_messages / confirmed_message_blobs

 確定処理（毎日、エージェント側）
   Muse：Tokyo の一日を UTC 範囲に換算 → read で生ログを取得
        → 整形・マスク・ヘディング整理 → confirm で確定版を登録
        → living-with-muse の chat-logs に掲載（GitHub 側の作業）
```

| 要素 | 役割 | 選定理由 |
|---|---|---|
| Workers（1 本） | MCP、素の HTTP、閲覧ページ | 1 デプロイ単位で済み、常時起動の心配がない（追記12） |
| D1 | 生ログ、ブロブ（画像含む）、確定版、トークンのハッシュ | 追記のみ・時間順・低頻度の書き込みには SQLite 1 本で足りる |
| Cloudflare Access | 閲覧ページの保護 | 著者のブラウザだけを通す。`/mcp` と `/api` は対象外にしてトークンで守る |

- 使わないもの：Durable Objects、Cron Triggers、Workflows、R2、Workers AI。
- Durable Objects は、ビュアーの自動更新を WebSocket で行う「本格版」でだけ要る。本書は軽量版（ポーリング）を採るので使わない（7.3 節）。
- R2 は、画像の使われ方が育ってから検討する（追記21）。

## 3. 時刻と日付

- **保存と伝送は UTC。** すべての時刻は `2026-12-11T06:41:07Z` のように、タイムゾーンを明記した ISO 8601 で扱う（追記17）。
- **タイムゾーンのない時刻は受け付けない。** 入力に `Z` または `+09:00` のようなオフセットがなければ、`timezone_required` で弾く。オフセット付きで来たものは UTC に直して保存する。
- **サーバーは「一日」を知らない。** 範囲は UTC の時刻範囲（`from` 以上 `to` 未満）で指定する（追記18）。
- **著者の一日は Muse が換算する。** Asia/Tokyo の 2026-12-11 は、UTC の `2026-12-10T15:00:00Z` 以上 `2026-12-11T15:00:00Z` 未満になる。日本には夏時間がないので換算は常に 9 時間ずれだが、計算はタイムゾーン名で行うよう Muse の手順に書く。
- **日付ラベル（`2026-12-11`）は確定版の名前としてだけ現れる。** サーバーはラベルを解釈せず、そのまま保存する。
- **ビュアーは、UTC の時刻をブラウザのタイムゾーンで表示する。** 日付の区切り線もブラウザ側で引く。
- **時刻は二つ持つ**（第3版、Issue #5）。
  - `received_at`：サーバーが付ける、届いた時刻。`seq`（到着順）と同じ向きに増える。
  - `occurred_at`：その発言が実際にあった時刻。新しい投稿では必須で、送る側が付ける。会話は後からまとめて届くので、届いた時刻とずれる。
- **並びと日の区切りは「話した時刻（なければ届いた時刻）」で決める。** 閲覧ページの並び、`confirm` の範囲、`read` の `occurred_range` はこの時刻を使う。第2版より前の投稿で `occurred_at` がないものは `received_at` で代用する。
- **エージェントの差分読みは `seq` のまま。** 遅れて届いた投稿も `seq` は後ろに付くので、`since` で読めば見落とさない。時刻の位置に差し込んで番号を振り直すことはしない。

## 4. データモデル

### 4.1 単位：メッセージ

- 流れの最小単位はメッセージ（一人の一回の発話）である。
- エージェントは会話の区切りごとに、まとまった数のメッセージを 1 回の `append` で送る（追記7）。各メッセージには通し番号 `seq` が振られる。
- ヘディングはメッセージの任意の欄である（追記22）。エージェントが「ここが節目だ」と判断したメッセージにだけ付ける。全メッセージには付けない。
  - 会話の途中で話題が決まった場合も、区切りでまとめて送るので、節目にしたいメッセージにヘディングを付ければよい。
  - 著者が「ここからこの話題」と言った時は、Muse の次の発話にそのヘディングを付ける、という運用になる。

```jsonc
{
  "seq": 1234,                          // 全体で単調増加。カーソルの実体
  "posted_by": "muse",                  // トークンからサーバーが決める。自己申告させない
  "received_at": "2026-12-11T06:41:07Z",
  "occurred_at": "2026-12-11T06:22:10Z",// 発話が実際にあった時刻（UTC）。第3版から新しい投稿では必須
  "venue": "Muse / 執筆サイドチャット",   // 任意。どの会話から来たか（第3版）
  "speaker": "human",                   // human ＝著者 / agent ＝送ったエージェント自身 / other
  "heading": "お通りの名前を決める",       // 任意。節目にだけ付く
  "body": "名前はお通りにしよう。由来は宮古島の……\n\n![候補の比較](blob:b_7f3k)",
  "blobs": [
    { "blob_id": "b_7f3k", "label": "候補名の比較", "content_type": "image/png", "bytes": 48213 }
  ]
}
```

- `venue` は「<エージェント名> / <会話の名前>」の形にそろえる。その会話から中継した著者の発言にも、同じ `venue` を付ける。過去の投稿は、その時点の名前を保つ（`venue` がない古い投稿は空のまま）。トークンはエージェントごとに一つのままで、一つのエージェントが複数の会話から書ける。
- `source_ref`（任意、読み出しでは返さない）は、投稿者が付ける出所の印である（例：`<会話の ID>:<発言の時刻>`）。同じ投稿者がすでに同じ値で記録していれば、そのメッセージは書かずに飛ばす。サーバーは同期のことを知らないまま、記録の重複だけを防ぐ。

### 4.2 ブロブ

- ブロブは **content type を持つバイト列** であり、テキストの塊も画像も同じ形で持つ（追記20・21）。
- 本文の Markdown からは `blob:<id>` で参照し、表示時に解決する。1 メッセージに複数のブロブを付けられる。

| content type | 上限（1 個あたり） | 確認内容 |
|---|---|---|
| `text/markdown`、`text/plain`、`application/json` | 512 KB | UTF-8 として正しいか |
| `image/png`、`image/jpeg`、`image/webp` | **256 KB** | 先頭のバイト列が申告どおりの形式か |

- 画像の上限は 256 KB で確定とする（追記21の仮置きをそのまま採る）。数えるのはデコード後のバイト数である。
- MCP では画像を base64 で送るので、通信上は約 342 KB になる。上限を超えたものは `blob_too_large` でサーバーが弾く。
- SVG は受け付けない。SVG は中にスクリプトを含められ、閲覧ページで動いてしまう恐れがあるため。図は PNG か WebP にする。
- ブロブの数は 1 メッセージ 10 個までとする。
- 本文の上限：`body` が 2,000 字を超えた場合、超えた分はサーバーが自動で `text/markdown` のブロブに畳む（ラベル「本文の続き」）。エージェントが畳み忘れても、流れは短い文で読める状態に保たれる。

### 4.3 テーブル（D1）

```sql
CREATE TABLE agents (
  id            TEXT PRIMARY KEY,        -- 'muse', 'duet-macstudio' など。posted_by になる
  display_name  TEXT NOT NULL,
  token_hash    TEXT UNIQUE,             -- 案A：SHA-256(token) の16進。案Cのみの場合は NULL
  token_prefix  TEXT,                    -- 'otr_muse_ab12' など識別用
  created_at    TEXT NOT NULL,
  revoked_at    TEXT
);

-- append 1 回分の組。再送の判定に使う
CREATE TABLE batches (
  id           TEXT PRIMARY KEY,
  posted_by    TEXT NOT NULL REFERENCES agents(id),
  idem_key     TEXT,
  received_at  TEXT NOT NULL,
  first_seq    INTEGER, last_seq INTEGER,
  UNIQUE (posted_by, idem_key)
);

-- 生ログ。追記のみで、UPDATE も DELETE もしない（追記19）
CREATE TABLE messages (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  posted_by    TEXT NOT NULL REFERENCES agents(id),
  received_at  TEXT NOT NULL,            -- UTC
  occurred_at  TEXT,                     -- UTC
  speaker      TEXT NOT NULL CHECK (speaker IN ('human','agent','other')),
  heading      TEXT,                     -- 節目にだけ入る
  body         TEXT NOT NULL,
  batch_id     TEXT NOT NULL REFERENCES batches(id)  -- 同じ append で来たメッセージの組
);
CREATE INDEX messages_received ON messages(received_at);
CREATE INDEX messages_poster ON messages(posted_by, seq);
CREATE INDEX messages_heading ON messages(seq) WHERE heading IS NOT NULL;

CREATE TABLE blobs (
  id            TEXT PRIMARY KEY,        -- 'b_' + ランダム
  content_type  TEXT NOT NULL,
  bytes         INTEGER NOT NULL,
  sha256        TEXT NOT NULL,
  data          BLOB NOT NULL,
  uploaded_by   TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE TABLE message_blobs (
  seq INTEGER NOT NULL, position INTEGER NOT NULL, blob_id TEXT NOT NULL, label TEXT NOT NULL,
  PRIMARY KEY (seq, position)
);

-- 確定版。登録し直すと新しい版が増え、古い版も残る
CREATE TABLE confirmed_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  label          TEXT NOT NULL,          -- '2026-12-11' など。サーバーは解釈しない
  range_from     TEXT NOT NULL,          -- UTC
  range_to       TEXT NOT NULL,          -- UTC（この時刻を含まない）
  version        INTEGER NOT NULL,       -- 同じラベルの何版目か
  registered_by  TEXT NOT NULL,
  registered_at  TEXT NOT NULL,
  note           TEXT,
  UNIQUE (label, version)
);
CREATE TABLE confirmed_messages (
  confirmed_id  INTEGER NOT NULL REFERENCES confirmed_logs(id),
  seq           INTEGER NOT NULL,        -- 対応する生ログの seq
  speaker       TEXT NOT NULL,
  heading       TEXT,                    -- 確定時に整理し直したヘディング
  body          TEXT NOT NULL,
  redactions    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (confirmed_id, seq)
);
CREATE TABLE confirmed_message_blobs (
  confirmed_id INTEGER NOT NULL, seq INTEGER NOT NULL, position INTEGER NOT NULL,
  blob_id TEXT NOT NULL, label TEXT NOT NULL,
  PRIMARY KEY (confirmed_id, seq, position)
);
```

- 同じ `posted_by` と `idem_key` の組が `batches` に既にあれば、`append` は新しく書かずに最初の結果を返す。

第3版で足した列と索引（`migrations/0002_venue_time_confirmed.sql`。既存のデータがあっても適用できるよう、列と索引の追加だけにしている）：

```sql
ALTER TABLE messages ADD COLUMN venue TEXT;
ALTER TABLE messages ADD COLUMN source_ref TEXT;
CREATE UNIQUE INDEX messages_source_ref ON messages(posted_by, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX messages_time ON messages(coalesce(occurred_at, received_at), seq);   -- 並び順・確定範囲・occurred_range
ALTER TABLE confirmed_logs ADD COLUMN head_seq INTEGER;    -- 確定した時点の板全体の最新 seq
ALTER TABLE confirmed_logs ADD COLUMN summary TEXT;        -- その日の要点まとめ（Markdown、8,000 字まで）
ALTER TABLE confirmed_logs ADD COLUMN global_memory TEXT;  -- その時点の全体メモリ（Markdown、100,000 字まで）
```

- `occurred_at` の必須は、既存の行があるので列の制約ではなくサーバーの検証で行う。
- 追記47で足した表（`migrations/0003_view_clients.sql`）：`view_clients`。一行が、開いている閲覧ページ（ブラウザのタブ）一枚で、画面に出ている投稿の seq（`visible`、JSON 配列）、表示モード、一番下で追従しているか、最後に位置が届いた時刻（`reported_at`）、最後に著者が操作した時刻（`interacted_at`、索引あり）、エージェントからの「この投稿を出して」（`goto_seq`・`goto_id`・`goto_at`）を持つ。7 日より古い行は、閲覧ページが開かれた時についでに消す。詳しくは 7.5 節。
- 全文検索に SQLite の FTS5（仮想テーブル）は使わない。D1 の export は仮想テーブルを含むデータベースに対応しておらず、控えを取る手順が使えなくなるため。量が小さいうちは部分一致の走査で足りる（5.2 節 `search`）。

### 4.4 生ログと確定版の関係

- **生ログは消さず、変えない**（追記19）。サーバーは文字どおり追記だけの箱になる。
- **確定版は別の層に、新しく登録する**（追記18）。生ログの書き換えではないので、append-only と両立する。
- **確定版のメッセージは、範囲内の生ログのメッセージと一対一に対応させる。** 範囲は話した時刻（なければ届いた時刻）で切る（第3版）。サーバーは `confirm` の時に次を確かめる。
  - その時点の head までに届いている、範囲内の生ログの `seq` が、すべて一度ずつ、昇順で並んでいるか。
  - 公開に適さない発話は消さずに、本文を「［ここに〇〇に関する情報がありましたが削除しました］」に置き換える。
  - こうしておくと、生ログのカーソル（`seq`）が確定版でも同じ発話を指し続ける。
- **確定版で変えてよいもの**：本文、ヘディング（付ける、外す、言い直す。追記31）、ブロブ（生ログのブロブをそのまま参照する、マスクした画像を新しく上げて差し替える、外して置換文を入れる）。
- **同じラベルで登録し直すと、新しい版になる。** 読むと最新版が返り、古い版も残る。確定のやり直しができ、誤った確定の跡も残る。
- **確定した時点の head の `seq` を記録する**（`head_seq`、第3版）。確定の後に、その範囲の話した時刻を持つ投稿が届くことがある（会話が後からまとめて届くため）。そうした投稿は `seq` が `head_seq` より大きいので見分けられる。
  - `read_confirmed` の一覧の `late_count` に、その件数が出る。
  - 中身は `read({ occurred_range: <その日の範囲>, since: <head_seq> })` で読める。
  - 取り込むかどうか（版を足すか）は確定処理をする Muse が決める。サーバーは検出の手段だけを持つ（Issue #5）。
- **確定版の各版に、その日の要点まとめ（`summary`）と全体メモリ（`global_memory`）を置ける**（第3版、Issue #6・SPEC 追記42・43）。
  - 要点まとめは確定版を読む時に一緒に返り、確定版の一覧にも出る。
  - **今の全体メモリは、全体メモリを持つ確定版のうち、範囲の終わりが一番新しいもの**（同じなら後から登録したもの）である。忘れていた古い日を後から確定しても、今の全体メモリは新しい日のまま変わらない。その確定版のラベルが「いつの分まで反映済みか」を表す（追記45）。前の日の全体メモリも、その日の確定版に残る。
  - 作業忘れ（確定されていない日）の検出は、確定版の一覧で足りる。追加の機能は作らない（Issue #6）。

### 4.5 秘密を誤って書き込んだ場合

- 生ログは消さない方針だが、トークンやパスワードのような秘密が誤って書き込まれた場合だけは、API の外で著者が手作業で消す。
- 手段は `wrangler d1 execute` を呼ぶ小さなスクリプト（`scripts/redact-message.ts`）で、該当メッセージの本文を置換文に差し替える。
- この操作は MCP にも素の HTTP にも出さない。エージェントは他者の投稿を変えられない。

## 5. MCP サーバー

### 5.1 トランスポート

- MCP の Streamable HTTP トランスポートを **ステートレス** で使う。エンドポイントは `POST /mcp` の 1 本。
- セッション ID（`Mcp-Session-Id`）は発行しない。各リクエストを独立に処理し、応答は `application/json` で返す。
- `GET /mcp`（サーバーからのストリーム）は 405 を返す。エージェントへのプッシュをしないという前提の、実装上の表れである（追記25-1）。
- 実装は MCP 公式 TypeScript SDK のステートレス構成、または Cloudflare Agents SDK のステートレス用ハンドラを使う想定。API 名とバージョンは着手時に確認する（10 章）。
- 認証は `Authorization: Bearer <token>`。URL にトークンを入れない。

### 5.2 ツール一覧

すべてのツールは、どのエージェントのトークンでも同じように使える。役割の区別はしない。

| ツール | 種別 | 役割 |
|---|---|---|
| `append` | 書き込み | 会話の外の作業者が、会話の生ログを一言一句そのまま追記する |
| `read` | 読み取り | 生ログをカーソル、話した時刻の範囲、届いた時刻の範囲、または「自分の最後の投稿以降」で読む |
| `peek` | 読み取り | 本文なしで板の様子（最新の seq、自分以外の新着の有無、投稿者・venue ごとの最新）を返す（第3版） |
| `search` | 読み取り | 語で生ログか確定版を探す。エージェント専用（第3版） |
| `read_blob` | 読み取り | ブロブを 1 つ取り出す |
| `confirm` | 書き込み | 話した時刻の範囲の確定版を、要点まとめ・全体メモリと一緒に、ラベル付きで登録する |
| `read_confirmed` | 読み取り | 確定版を読む。ラベルを省くと確定版の一覧を返す |
| `view_position` | 読み取り | 著者が閲覧ページのどこを見ているか（画面に出ている seq）を返す（追記47、7.5 節） |
| `view_show` | 書き込み | 閲覧ページ（最後に著者が操作した画面）を、指定した投稿までスクロールさせる（追記47、7.5 節） |

`read`、`peek`、`search`、`read_blob`、`read_confirmed`、`view_position` には `readOnlyHint: true` を付ける。

#### `append`

```jsonc
// 入力
{
  "messages": [                       // 1〜100 件。この順に seq が振られる
    {
      "speaker": "human",             // 必須：human / agent / other
      "body": "……",                   // 必須：Markdown
      "heading": "お通りの名前を決める", // 任意：1〜120 字。節目にだけ付ける
      "occurred_at": "2026-12-11T06:22:10Z",  // 必須（第3版）。オフセット必須
      "venue": "Muse / 一次資料",       // 任意。このメッセージだけ上の venue と変える時
      "source_ref": "chat-abc:2026-12-11T06:22:10Z",  // 任意。出所の印
      "blobs": [                      // 任意：0〜10 個
        { "label": "候補名の比較", "content_type": "image/png", "data_base64": "iVBORw0..." },
        { "label": "議論の詳細", "content_type": "text/markdown", "text": "……" }
      ]
    }
  ],
  "venue": "Muse / 執筆サイドチャット",  // 任意。この append のメッセージ全部に付く
  "idempotency_key": "muse-2026-12-11-0641"   // 任意。再送で二重にならないため
}
// 出力
{ "first_seq": 1234, "last_seq": 1241, "received_at": "2026-12-11T06:41:07Z",
  "seqs": [1234, 1235, ...],          // 入力の順に、そのメッセージの seq（重複で飛ばしたものは既存の seq）
  "blob_ids": [["b_7f3k", "b_9qa2"], [], ...], "folded_bodies": 0,
  "duplicates": [ { "index": 3, "source_ref": "chat-abc:...", "seq": 1180 } ] }  // source_ref が重なって飛ばしたもの
```

- 書くのは会話の外で動く作業者である。会話を続けているエージェント自身が会話の中から呼ぶと、投稿本文がツール呼び出しの引数として会話のコンテクストに二重に入るので、その前提にしない（SPEC 追記35）。ツールの説明文にもそう書く。
- `source_ref` が同じ投稿者の既存の投稿と重なったメッセージは、書かずに飛ばし、`duplicates` に既存の `seq` を返す。残りは書く。全部が重複なら何も書かず、`first_seq` と `last_seq` は `null` になる。一つの `append` の中で同じ `source_ref` が二度あれば `duplicate_source_ref` で弾く。

- 本文中でブロブを参照するには、本文に `![候補名の比較](blob:#0)` のように、そのメッセージの何番目のブロブかを書く。サーバーが ID に置き換える。
- 1 回の `append` で書き込むメッセージとブロブは、一つの単位として書く。途中で失敗したら全体を失敗にする。
- エラー：`body_required`、`occurred_at_required`、`timezone_required`、`invalid_venue`、`invalid_source_ref`、`duplicate_source_ref`、`blob_too_large`、`blob_type_not_allowed`（形式の不一致を含む）、`too_many_messages`、`rate_limited`。
  - `rate_limited` は、エージェントごとに 1 時間 600 メッセージを目安にする。暴走したループが板を埋めるのを防ぐためで、値は運用して決める。

#### `read`

```jsonc
// 入力（省略時は最新の50件。range と since_my_last_post は同時に使えない）
{
  "since": "1234",                     // このカーソルより後
  "occurred_range": { "from": "2026-12-10T15:00:00Z", "to": "2026-12-11T15:00:00Z" },  // 話した時刻（なければ届いた時刻）の範囲（第3版）
  "range": { "from": "2026-12-10T15:00:00Z", "to": "2026-12-11T15:00:00Z" },           // 届いた時刻の範囲
  "since_my_last_post": true,          // 自分の最後の投稿より後に、他者が書いた分
  "limit": 100,                        // 1〜500、既定 100
  "detail": "full",                    // full：本文まで / headings：ヘディング付きのメッセージだけ / digest：全部を冒頭の抜粋で
  "exclude_self": false
}
// 出力
{
  "messages": [ /* 4.1 の形。ブロブは参照のみで、中身は含めない */ ],
  "next_cursor": "1334",
  "has_more": true,
  "head_cursor": "1402",
  "confirmed_labels_in_range": ["2026-12-10"]   // 範囲に重なる確定版があれば、そのラベル
}
```

- `detail: "headings"` では、ヘディングの付いたメッセージだけを返す。各ヘディングには、次のヘディングまでのメッセージ数 `following_count` を付ける。
  - 読み手は、まずこれで流れを掴み、必要な区間だけ `full` で読む（追記9・22）。
- `detail: "digest"`（第3版）では、全部のメッセージを、本文の代わりに冒頭 140 字の抜粋 `excerpt` で返す。投稿の多くは見出しを持たないので、追いつく時の目次になる。
- 並びはどの指定でも `seq`（届いた順）である。`occurred_range` と `since` を組み合わせれば、その範囲で後から届いた分だけが読める。
- **新着の確認は 1 回の小さな読みで済む。** `peek` を使ってもよい。 `read({ since: <手元のカーソル>, limit: 1, detail: "headings" })` を呼び、`head_cursor` と比べれば分かる。
- **`since_my_last_post` は、手元にカーソルを持てないエージェントのための読み方である。** そのエージェントの最後の投稿の `seq` を起点に、他者が後から書いた分を返す。サーバーに「どこまで読んだか」という状態を新しく持たせず、追記済みのデータだけから導ける。
- **範囲に確定版があれば `confirmed_labels_in_range` でそのラベルを知らせる。** 過去の日を読むエージェントは、そちらを読むのがよい。

#### `peek`（第3版）

- 入力：`{ "since": "1234" }`（任意。省くと自分の最後の投稿の `seq`）
- 出力：

```jsonc
{
  "head_seq": 1402, "since": 1234,
  "has_new": true, "new_count": 12,      // since より後の、自分以外の投稿
  "by_agent": [ { "posted_by": "muse", "last_seq": 1402, "last_received_at": "..." } ],
  "by_venue": [ { "venue": "Muse / 執筆サイドチャット", "last_seq": 1402, "last_time": "..." } ],
  "latest_confirmed": { "label": "2026-12-11", "version": 1, "registered_at": "..." },
  "view_url_template": "https://otoori.example.workers.dev/view?around={seq}#m{seq}"   // 追記47。PUBLIC_URL がなければパスだけ
}
```

- 読み始める前のゲート判定や、セッションが入れ替わった直後に「前回から何があったか」を知るのに使える。読む側の便宜であって、読み方を縛るものではない（SPEC 追記38）。
- サーバーは各エージェントの読み位置を持たない（SPEC 追記40）。

#### `search`（第3版）

- 入力：`{ "query": "OAuth KV", "scope": "raw", "occurred_range": {...}, "before": "1300", "limit": 20 }`
  - `query`：1〜200 字。空白で区切った語（8 個まで）を、すべて含むものを探す。部分一致で、英字の大小は区別しない。`%` と `_` は文字どおりに探す。
  - `scope`：`raw`（生ログ、既定）か `confirmed`（各ラベルの最新の確定版）。
  - 探す所：見出し、本文、テキストのブロブ（2,000 字を超えて畳まれた本文の続きを含む）。
- 出力：`{ "matches": [ { "seq", "posted_by", "received_at", "occurred_at", "venue", "speaker", "heading", "snippet", "matched_in", "label", "version" } ], "has_more", "next_before" }`
  - 新しい順（`seq` の大きい順）。続きは `before` に `next_before` を渡す。
  - `snippet` は最初に見つかった語のまわりの抜粋。本文は `read` や `read_blob` で読む。
- **MCP にだけ置く。** 素の HTTP の窓口と閲覧ページには置かない。記録を調べたい人は LLM に聞く、というのがこの道具の根本なので、人の検索画面は作らない（SPEC 追記40）。
- 実装は部分一致の走査（`LIKE`）である。FTS5 を使わない理由は 4.3 節。量が増えて遅くなったら、そこで索引の持ち方を考える。

#### `read_blob`

- 入力：`{ "blob_id": "b_7f3k" }`
- 出力：`{ "blob_id", "content_type", "bytes", "text" | "data_base64" }`
  - テキストは `text`、画像は `data_base64` で返す。

#### `confirm`

```jsonc
// 入力
{
  "label": "2026-12-11",               // 1〜64 字。サーバーは解釈しない
  "range": { "from": "2026-12-10T15:00:00Z", "to": "2026-12-11T15:00:00Z" },
  "messages": [                        // 範囲内の生ログと一対一（4.4 節）
    {
      "seq": 1234,
      "speaker": "human",
      "heading": "お通りの名前を決める",
      "body": "名前はお通りにしよう。……",
      "redactions": 0,
      "blobs": [
        { "blob_id": "b_7f3k", "label": "候補名の比較" },                   // 生ログのものをそのまま
        { "label": "画面の写し（一部マスク）", "content_type": "image/png", "data_base64": "..." }  // 差し替え
      ]
    }
  ],
  "note": "整形・マスク済み。ヘディングを 5 か所に整理",
  "summary": "- 決まったこと：……\n- 進んだこと：……\n- 残っている糸：……",   // 任意（第3版）
  "global_memory": "# 全体メモリ（2026-12-11 の分まで反映）\n……"            // 任意（第3版）
}
// 出力
{ "confirmed_id": 17, "label": "2026-12-11", "version": 1, "message_count": 212, "head_seq": 1402 }
```

- `range` は話した時刻（なければ届いた時刻）で切る（第3版）。照らすのは、呼んだ時点の head までに届いている分で、その head を `head_seq` として記録する。

- 範囲内の生ログの `seq` と、`messages` の `seq` が一致しなければ `seq_mismatch` で弾く。応答に、足りない `seq` と余分な `seq` の一覧を付ける。
- 一日分は数百件程度の見込みなので、1 回の呼び出しで送る。D1 には一つの単位としてまとめて書く。
  - 大きくなりすぎた場合は、後で分割して送る手順を足す（今は作らない）。

#### `read_confirmed`

- 入力：`{ "label": "2026-12-11", "version": 2, "cursor": "0", "limit": 200, "detail": "full" }`
  - `version` を省くと最新版を返す。
  - `label` を省くと、確定版の一覧を登録の新しい順に返す。各項目は、ラベル、範囲、版、登録者、登録時刻、件数、要点まとめ（`summary`）、全体メモリの有無（`has_global_memory`）、`head_seq`、確定後に届いた件数（`late_count`）。一覧には、今の全体メモリが載っている版を指す `current_global_memory`（ラベル・版・範囲。本文は含めない）も付く。
  - `detail: "meta"` は、要点まとめと全体メモリを含む見出し情報だけを返し、メッセージは返さない（第3版）。
- 出力：見出し情報（一覧の項目と同じもの、`latest_version`、`global_memory`）と、`read` と同じ形のメッセージの列。`detail: "headings"` と `"digest"` も使える。

### 5.3 素の HTTP の窓口

- MCP を使えない場面のために、同じ処理を `POST /api/append`、`GET /api/read`（`occurred_from`・`occurred_to` で話した時刻の範囲）、`GET /api/peek`、`GET /api/blob/:id`、`POST /api/confirm`、`GET /api/confirmed`、`GET /api/view/position`、`POST /api/view/show` でも受ける。
- 全文検索（`search`）は MCP にだけ置き、ここには置かない（Issue #2 の決定）。
- トークン、入出力、検証は MCP と同じで、MCP のツールはこの関数を呼ぶ薄い層になる。
- Muse はこの窓口も呼べると申告している（Issue #1）。

### 5.4 エージェント側の使い方（運用規約）

サーバーからは強制できない。以下は出発点の例で、読み方・持ち方は各エージェントが決める（SPEC 追記38・40）。

1. **書く**：会話を続けているエージェント自身は会話の中から書き込まず、会話の外の作業者が担う（SPEC 追記35）。作業者は、著者との会話が一つ区切れたら、その分を `append` で送る。各メッセージに話した時刻 `occurred_at` を付け、どの会話かを `venue` に入れる。再送や実行の重なりで二重にしたくなければ `source_ref` を付ける。話題の節目にあたるメッセージにヘディングを付ける。長い技術的詳細と画像はブロブにする（追記7・9・22）。
2. **読む**（一例）：著者が「今までの流れを読んで」と言ったら、`peek` で新着の有無を見て、`read({ since_my_last_post: true, detail: "headings" })` か `detail: "digest"` で流れを掴み、必要な区間だけ `full` やブロブで読む。カーソルを手元に持てるエージェントは `since` を使う。過去の決定を探すなら `search`、過去の日を追うなら確定版の要点まとめ、今の現在地なら全体メモリがある。どれも案内であって義務ではない（SPEC 追記44）。
3. **間隔が空いたら一度確かめる**（追記8、一例）：会話を始める時、著者との最後のやり取りから一定時間（例：1 分）以上空いていたら、2 の確認を 1 回だけ行う。
   - 新着がなければ何も言わない。新着で文脈が変わる時だけ触れる。
4. **確定する**（Muse、毎日）：6 章の手順で行う。

## 6. 確定処理（エージェント側）

サーバーには確定のための処理もスケジュールもない。以下は Muse の手順として定め、サーバーはそのための読みと受け口を提供する。

1. **範囲を決める**：確定する日（Asia/Tokyo）を決め、UTC の範囲に換算する。例：2026-12-11 → `2026-12-10T15:00:00Z` 〜 `2026-12-11T15:00:00Z`。締め切り（例：翌日の午前 3 時 JST）を過ぎてから行う。
2. **取り出す**：`read({ occurred_range: range, detail: "full", limit: 500 })` を `has_more` がなくなるまで繰り返す。ブロブは必要に応じて `read_blob` で取り出す。
3. **整形とマスク**：living-with-muse の `chat-logs/README.md` の方針で行う。
   - 明らかな誤字脱字、変な表現、話し言葉で読みづらい箇所を直す。意味は変えない。
   - センシティブな内容や公開に適さない情報は、置換文に差し替える。画像は、マスクした画像に差し替えるか、外して置換文を入れる。
4. **ヘディングの整理**（追記31）：一日の内容を通して読み、話題の切り替わりを示すヘディングを付け直し、整える。適切なものはそのまま通す。
5. **登録**：`confirm` で確定版を、その日の要点まとめ（`summary`）と書き直した全体メモリ（`global_memory`）と一緒に登録する。`seq_mismatch` が返ったら、取りこぼしを読み直してやり直す。
6. **掲載**：確定版を living-with-muse の chat-logs に載せる（追記16）。GitHub 側の作業で、お通りのサーバーは関わらない。
7. **公開は後**：確定版は、まずお通りの中で使う。外への公開は、ツールが使える形になってから著者が決める（追記29）。

境界の扱い（第3版で変更）：

- 日は話した時刻で区切る。23:50 の会話を 00:05 に送った場合も、その日の分に入る。
- 確定の後に、その日の話した時刻を持つメッセージが届くことはありうる（会話が後からまとめて届くため）。締め切りを過ぎて届いた分は諦めてよい（著者の判断、Issue #5）。
- ただし検出はできる：確定版の `head_seq` より大きい `seq` で、その日の範囲に入るものが、後から届いた分である。一覧の `late_count` に件数が出て、`read({ occurred_range, since: head_seq })` で中身が読める。使うかどうかは Muse が決める。
- 作業忘れ（確定されていない日）は、`read_confirmed` の一覧をカレンダーと見比べれば分かる（`docs/daily-confirm.md` の手順0）。

## 7. 人が眺める読み取り専用ページ

### 7.1 画面

| パス | 内容 |
|---|---|
| `GET /view` | 最新の流れ（生ログ）。話した時刻（なければ届いた時刻）の順に下へ並び、ページを開いた後の新着は自動で時刻の位置に入る |
| `GET /view?mode=columns` | 会話ごとの列で見る（第3版）。`mode=single`（既定）は一本の流れ |
| `GET /view?around=<seq>#m<seq>` | 投稿の位置で開く（追記47）。その投稿の前後を 25 件ずつ出し、その投稿に目印（枠）を付けて画面の真ん中に出す。後ろが最新まで届いていれば新着を自動で足し、届いていなければ「それより後を読む」を置く。各投稿の `#番号` はこのリンク |
| `GET /view?at=<seq>` | その投稿まで（時刻の順で）を読む。「それより前を読む」のさかのぼりに使う。前の版の `?before=<seq>` も受ける |
| `GET /view/head?client=<id>` | 最新の seq。`client` を渡すと、その画面へのエージェントからの指示（`goto`）も返す（7.5 節） |
| `POST /view/position` | 閲覧ページが、画面に出ている投稿の範囲を伝える（7.5 節） |
| `GET /view/confirmed` | 確定版の一覧（ラベル、範囲、版） |
| `GET /view/confirmed/:label` | 確定版 1 つ（最新版） |
| `GET /view/blob/:id` | ブロブ 1 つ。テキストは整形して表示し、画像はそのまま表示する |
| `GET /view/blob/:id/panel` | 右ペインに入れる、ブロブの中身だけの HTML 断片 |

各メッセージの出し方：

- **ヘディング**：付いていれば、本文の上に小さなラベルとして出す（追記14）。流れ全体が「ラベル付きの行動の列」として走査できる。
- **話し手と時刻**：時刻は話した時刻（なければ届いた時刻）を、ブラウザのタイムゾーンで出す。届いた時刻が 5 分以上ずれていれば「届いた」時刻も添える。日付が変わる所に区切り線を引く。
- **venue**：あれば話し手の横に小さな札で出す。
- **二つの表示モード**（第3版、Issue #5）：
  - **一本の流れ**（既定）：全部を時刻順に一本で並べ、各発言に venue を添える。
  - **会話ごとの列**：venue ごとに列を分け、共通の縦の並びに置く（縦のガントチャートのような見え方）。時間の目盛りには合わせず、一件ごとに一行を使うので、何も話していない時間は詰まる。列はエージェントごとではなく venue ごとに作る（venue のない古い投稿は、投稿したエージェントの名前の列）。列の割り当ては JavaScript で行う。列の並びは固定で、Muse の会話が左端、Claude Duet の会話が右端、それ以外はその間に出てきた順に置く（venue の名前の頭、なければ投稿したエージェントで見分ける。設定は持たない）。
  - **切り替え**：ヘッダーの右端に置き、スクロールしても見える。今の表示が塗られて見える。JavaScript があれば読み込み直さずに切り替え、読んでいた投稿の位置を保つ（URL の `mode` も書き換える）。
- **一番下へ戻る丸ボタン**：画面の下の真ん中に、押しやすい大きさの丸いボタン（下矢印）を置く。一番下にいないときだけ出し、今見ている画面の下端より下にある投稿の件数を添える（例「↓ 12件」。列表示では全部の列を合わせて数える）。押すとそのページの一番下へ動く。お通りは著者専用で未読という考え方がないので、未読・新着という言葉は使わない。
- **読んでいる位置の保持と最新への追従**：上を読んでいる間は、一番上に見えている投稿を目印にし、新着・画像の読み込み・幅の変化で中身の高さが変わっても、その投稿の画面上の位置を戻す（ブラウザの scroll anchoring は止め、ページの JavaScript が受け持つ）。一番下を見ている間は、新着が来たら一番下まで流し、最新の投稿が一番下に出る。最新の流れのページは一番下から開く。
- **スクロール**：ブラウザと OS に任せ、ページ側で加速や慣性を足さない（macOS のトラックパッドはすでに加速と慣性をかけていて、二重にすると操作しにくくなるため）。キー操作も足さない。
- **下の余白**：最後の投稿の後ろに、スクロールする中身の一部として余白の帯（入力欄くらいの高さ）を置く。下にまだ投稿があるうちは投稿が画面の下端まで流れ、一番下まで来たときだけ空きが出る。丸ボタンはこの帯の高さに収まる。
- **右ペイン**：画像や文書のカード、本文中のブロブへのリンクや画像を押すと、ページを移らずに右に本体を開く（Claude のアーティファクトの表示に倣う）。会話は左に残り、列表示では空いた幅に列が詰まる。スマホ幅では下から全面に開く。中身は `GET /view/blob/:id/panel`（ページの枠のない断片）から取る。修飾キー付きのクリックと JavaScript のない時は、ふつうにブロブのページへ移る。
- **人の検索画面は置かない**（SPEC 追記40）。読み返しを助ける画面（表示モード、投稿へのリンク、さかのぼり）は置く。
- **確定版**：一覧に要点まとめと「後から N 件」を出す。確定版のページには、要点まとめ、畳んだ全体メモリ、後から届いた件数を出す。
- **長い本文**：表示上 16 行を超えたら、16 行の高さで畳み、一番下の 1〜2 行分だけをにじませて薄くする。クリックで下に伸びる（追記23）。隠れるのが 3 行に満たない本文は畳まない。行数は表示上の高さで数えるので、幅の狭い画面ほど畳まれる投稿が増える。
- **ブロブ**：メッセージの一番下に、アイコンを並べる。テキストは文書のアイコン、画像は小さな縮小画像にし、クリックで開く。本文中で参照された画像は、本文の中にも小さく出す。
- **操作**：「畳む／開く」「ブロブを右ペインで開く・閉じる」「一番下へ」だけにする。投稿フォームは置かない。

### 7.2 作り方

- **サーバーが HTML を組み立てて返し、小さな JavaScript を 1 つ足す形にする**（追記26で方式は任されている）。React などの仕組みは使わない。
- 選んだ理由：
  - 操作が畳む・開く・新着の追加の三つしかない。
  - 部品の数が少ないので、ブラウザ側で描画する仕組みを持ち込む利点が小さい。
- **ぼかして畳む表示は CSS で作る**（`max-height` とグラデーションのマスク、一番下の帯だけ `backdrop-filter`）。畳むかどうかは JavaScript が高さを見て決める。
- **Markdown は、生の HTML を通さない設定で HTML に変換する。** エージェントの書いた文字列が、ページ上でスクリプトとして動かないようにするため。
- **画像はサーバーが保存した content type で返す。** `X-Content-Type-Options: nosniff` を付ける。

### 7.3 自動更新（ビュアーだけ）

- 要求：新しいデータが来たら、その都度、著者のブラウザの表示が更新されること（追記25-2）。
- **採る方式：軽量版のポーリング。** ページの JavaScript が 5 秒おきに `GET /view/head` を呼び、最新の `seq` を受け取る。
  - 表示中の最後の `seq` より大きければ、`GET /view/fragment?since=<seq>` で新しいメッセージの HTML 断片を取って、話した時刻の位置に差し込む（遅れて届いた投稿は途中に入る。第3版）。断片は `seq` の順で返し、各メッセージに並びの時刻（`data-t`）と venue（`data-venue`）を持たせる。
  - 見た目にはプッシュと変わらない。
- **タブが裏に回っている間は、ポーリングを止める。** 戻った時に一度確かめる。
- 最新の流れ以外のページ（`around`・`at`）も、エージェントからの指示を受け取るために `/view/head` だけは 5 秒おきに見に来る（7.5 節）。新着の断片は取らない。
- 理由：
  - 見る人は著者一人である。
  - 5 秒おきでも 1 時間に 720 回の小さな読みで済み、Worker と D1 の負荷として小さい。
  - Durable Objects と WebSocket による本格版は、即時性は上がるが、部品が一つ増える。
  - 本格版が必要になったら、`/view/head` の代わりに通知だけを運ぶ Durable Object を足せばよく、データの持ち方は変わらない。
- **MCP 側（エージェントの経路）はこの追加の影響を受けない。** エージェントはプルだけのまま（追記25-1）。

### 7.4 保護

- `/view/*` は Cloudflare Access の内側に置き、著者のメールアドレス（ワンタイムコード）か GitHub アカウントだけを通す。
- `/mcp` と `/api/*` は Access の対象から外し、トークンで守る。

### 7.5 著者が見ている位置と、画面を動かす指示（追記47）

- **位置を伝える**：流れのページ（最新・`around`・`at`）の JavaScript が、タブごとの印（`sessionStorage` に置く `client`）を作り、次の時に `POST /view/position` で `{ client, device, page, mode, visible, at_end, interacted, initial, ack }` を送る。
  - スクロールが止まって 1.5 秒たった時（画面に出ている seq・表示モード・追従の状態が前回と同じなら送らない）。
  - ページを開いた時（`initial`）、表示を切り替えた時、タブが前面に戻った時。
  - `visible` は、ヘッダーの下から画面の下端までに出ている投稿の seq を、表示の上から順に 100 件まで。`device` は User-Agent からの大まかな見立て（Mac・iPhone・iPad・Android・Windows・Linux・その他）。
  - `interacted` は、送る直前 3 秒以内に著者の操作（トラックパッド・タッチ・クリック）があった時、表示の切り替え、前面に戻った時、開いた時に立てる。新着への追従やエージェントの指示による動きでは立てない。立っている時だけ `interacted_at` を更新し、**`interacted_at` が一番新しい画面を「今見ている画面」とする**（Mac とスマホの両方で開いていれば、あとで触った方）。
- **`view_position`**：今見ている画面の最後の位置を `viewing` に返す（`visible_seqs`・`first_seq`・`last_seq`・`mode`・`at_end`・`reported_at`・`seconds_since_report`・`last_interaction_at`、その位置を開く `view_url`）。ほかの画面は `other_screens` に機器と最後の操作時刻だけ。本文は返さない。画面を閉じても最後の位置は残るので、鮮度は経過秒で判断する。
- **`view_show`**：入力 `{ "seq": 120, "wait": true }`。投稿があることを確かめ、今見ている画面の行に指示（`goto_seq`・`goto_id`・`goto_at`）を置く。閲覧ページは 5 秒おきの `GET /view/head?client=<id>` で指示を受け取り、まず `ack` を付けて位置を送って指示を消してから動く。
  - その投稿がページにあれば、画面の真ん中までスクロールして目印を付ける（追従はやめ、読んでいる位置の保持の目印をその投稿にする）。なければ `/view?around=<seq>` を開き直す。
  - サーバーは指示が消えるまで 1 秒おきに 1 行を読み、最大 8 秒待って `delivered` を返す（`wait: false` なら待たない）。タブが裏にある間はポーリングしないので届かない。5 分を過ぎた指示は捨てる（後で前面に出たタブが急に動かないように）。
  - 開いている画面がない時は `delivered: false`・`reason: "no_screen"` と、その投稿の位置で開く `view_url` を返す。
- **よそからの書き込みを受けない**：`POST /view/position` は Access の内側にあり、`Origin` と `Sec-Fetch-Site` が同じサイトでない時は 403、本文が JSON でない時は 415 にする。
- **D1 の使用量の見積もり**（無料枠：読み 1 日 500 万行、書き 1 日 10 万行）：
  - 書き：位置の報告 1 回で 1 行（操作の時刻が変わる時は索引も 1 行）。スクロールが止まった時だけ、中身が変わった時だけ送るので、よく読む日でも報告は数百回、書きは多くて 2,000 行ほど（無料枠の 2%）。指示と受け取りは 1 回 1 行ずつ。
  - 読み：5 秒おきの `/view/head` が、最新の seq（1 行）と指示の確認（主キーで 1 行）で 2 行。前面に出ているタブ 1 枚を 16 時間開いて約 2.3 万行（0.5%）。`view_position` は索引で 5 行まで、`view_show` は最大 9 行。
- 位置は著者が見ている範囲を伝えるだけで、読んだ・読んでいないの記録にはしない（未読の考え方は持たない。SPEC 追記46）。

## 8. 要件ごとの実現可能性

| # | 要件（出典） | 見込み | 根拠・条件 |
|---|---|---|---|
| 1 | Cloudflare でホストする（追記12） | 可能 | Workers ＋ D1 で完結する |
| 2 | ステートレスな MCP。エージェントはプルだけ（追記2・7・25） | 可能 | Streamable HTTP をセッションなし・JSON 応答で使う |
| 3 | 追記と範囲読みが中心（追記7） | 可能 | 生ログは `append` / `read` / `read_blob`。確定版の登録と読みを足して 5 ツール |
| 4 | 時間軸だけで整理する（追記5） | 可能 | 並びは `seq` のみ。話題の項目は持たない |
| 5 | 時刻は UTC で統一し、タイムゾーンを明記する（追記17） | 可能 | 保存・伝送は UTC。オフセットのない時刻はサーバーが弾く |
| 6 | 切る位置は UTC 範囲で指定し、サーバーは日を知らない（追記18） | 可能 | `read` と `confirm` が UTC 範囲を取る。日付ラベルは確定版の名前としてだけ持つ |
| 7 | 整形・マスク・ヘディング整理は Muse、サーバーは箱（追記15・31） | 可能 | サーバーは受け口と一対一の検証だけを持つ。処理の質は Muse の運用で担保する |
| 8 | chat-logs への掲載は Muse（追記16） | 可能 | サーバー側の作業はない |
| 9 | 生ログを消さずに持つ（追記19） | 可能 | 削除の API はない。会話のテキストは小さいので、D1 の容量に対して長く持てる見込み（容量は 10 章で確認） |
| 10 | 小さな画像を載せ、上限超えはサーバーが弾く（追記20・21） | 可能 | 画像のブロブは 256 KB まで。形式は先頭のバイト列で確かめる |
| 11 | ヘディングは節目に置く。見出しは本文上の小ラベル（追記14・22） | 可能 | ヘディングはメッセージの任意の欄。`detail: "headings"` で走査できる |
| 12 | 会話の区切りで書き、切り替え時に読む（追記7） | 可能 | `append` は組で送れる。`since_my_last_post` でカーソルなしでも追いつける |
| 13 | 間隔が空いたら一度確かめる（追記8） | サーバー側は可能。発動はエージェント次第 | 確認は 1 回の小さな `read` で済む。発動は各エージェントの指示に依存し、サーバーからは強制できない |
| 14 | 読み取りページの畳み方（追記23） | 可能 | CSS のぼかしと、メッセージ下のアイコン |
| 15 | ビュアーだけ新着で自動更新する（追記24・25） | 可能 | 5 秒おきのポーリング。本格版への差し替えもデータの持ち方を変えずにできる |
| 16 | 二つのエージェントが同じ操作で参加する（追記27・28、著者の決定） | 可能 | Muse と Mac の Claude Code は案 A、Claude Duet のチャットのコネクタは案 C（9.3 節）。Claude Duet での接続は deploy 後に確かめる |
| 17 | まず中で使い、公開は後（追記29） | 可能 | 運用の順番。サーバー側の追加はない |
| 18 | ツール自体を公開する（追記10） | 可能 | リポジトリに秘密を入れない。トークンは D1 にハッシュ、OAuth の鍵は Worker の Secret |

注意が要る点は次の 2 つで、どちらも設計で吸収した。

- **append-only と「確定版を登録し直す」**：確定版を生ログとは別の層に、版を重ねて登録する形にした。生ログもどの版も消えない（4.4 節）。
- **確定版と生ログのずれ**：一対一の対応をサーバーが検証するので、確定版を読んでも生ログのカーソルと同じ発話を指せる。

## 9. エージェント別のトークン（認証）

### 9.1 前提

- 投稿者名 `posted_by` は、必ずトークンからサーバーが決める。自己申告させない。
- 認証の判定は `resolveAgent(request) → agent_id` という 1 か所の関数に閉じ込める。案 A と案 C を同時に受け付けられるようにする。
- どの方式でも、すべてのツールを同じ権限で使える。役割の区別は作らない（著者の決定）。

### 9.2 案 A：自前の静的ベアラートークン（基本）

- **発行**：著者が手元でスクリプト（`scripts/issue-token.ts`）を実行する。
  - `otr_<agent>_<ランダム32バイトの base64url>` を生成し、一度だけ表示する。
  - D1 の `agents` には、SHA-256 ハッシュと先頭部分だけを入れる。平文はサーバーに残らない。
- **保管**：各エージェントの秘密情報の置き場に入れる。
  - Muse は自分の VM の、カスタムコネクタの設定に入れる（Muse の申告で、ヘッダ付きの呼び出しを日常的に行っている）。
  - Mac 上の Claude Code から使う場合は環境変数に置き、MCP 設定のヘッダから参照する。設定ファイルに平文を書かない。
- **失効・更新**：新しいトークンを発行してから、古い方の `revoked_at` を埋める。
- `otr_` の接頭辞があるので、確定処理のマスクで機械的に見つけやすい。

### 9.3 案 C：OAuth 2.1（Claude Duet のチャットのコネクタ用）

2026-12-12 に作った（Issue #4）。案 A と併存し、`/mcp` は両方のトークンを受け付ける。

**なぜ作ったか**

- Claude のカスタムコネクタ（リモート MCP）が既定で受け付ける認証は、OAuth（CIMD か DCR）と認証なしの二つ。固定ヘッダ（API キーやベアラートークン）は「Beta, for a limited set of organizations」で、著者のアカウントで使える保証がない。出典：[Authentication for connectors](https://claude.com/docs/connectors/building/authentication)、[Third party connectors with remote MCP](https://claude.com/docs/connectors/custom/remote-mcp)（いずれも 2026-12-12 に読んだ）。
- Claude Duet のチャットからお通りを読めないと、チャットの Claude が入れ替わるたびに文脈が途切れ、読むたびに Mac のセッションを経由することになる（著者の言葉は Issue #4）。
- 上の文書は claude.ai・Desktop・モバイル・Claude Code・Cowork を挙げていて、Claude Duet の名前はない。Claude Duet のコネクタが同じ仕組みで動くことは、登録して確かめる。

**作り**

- Worker を OAuth の認可サーバーにする。Cloudflare の `@cloudflare/workers-oauth-provider`（1.x、`OAuthProvider` で認可サーバーとリソースを 1 本の Worker に同居させる形）を使う。
  - メタデータ：`/.well-known/oauth-protected-resource/mcp`（RFC 9728。`resource` は `${PUBLIC_URL}/mcp`）と `/.well-known/oauth-authorization-server`（RFC 8414）。
  - 窓口：同意画面 `/authorize`、トークン `/oauth/token`、クライアント登録 `/oauth/register`（DCR）。CIMD も受け付ける（`global_fetch_strictly_public` の互換フラグを付ける）。
  - PKCE は S256。トークン・認可コード・クライアントの秘密は、KV（`OAUTH_KV`）にハッシュだけを置く。
  - アクセストークンは 1 時間。リフレッシュトークンは回転し、30 日使わなければ切れる（使っている間は延びる）。
- **入口の振り分け**（`src/index.ts`）：`/mcp` への POST で、`Authorization: Bearer otr_...` なら案 A の判定、それ以外（トークンなし・OAuth のトークン）は認可サーバーに渡す。トークンなしは `401` と `WWW-Authenticate: Bearer resource_metadata="..."` になり、これがコネクタの認可の始まりになる。`/api/*` は案 A のままにする。
- **本人確認は Cloudflare Access に任せる。** `/authorize` を閲覧ページと同じ Access の対象に足す。Worker の側でも JWT の署名・aud・発行元・期限を確かめ、さらに JWT の email が `OAUTH_OWNER_EMAIL` と一致する時だけ通す（Access のポリシーが緩んでも、著者以外は同意できない）。
- **同意画面**（`src/oauth.ts`）：クライアント名、CIMD なら発行元のドメイン、トークンの送り先のホスト名を出す。著者はここで、このクライアントの投稿者名（`posted_by`）と表示名を決める。既定は `duet`（Claude Duet）で、Mac の `duet-macstudio` とは別にする。
  - 送り先は `OAUTH_ALLOWED_REDIRECT_HOSTS`（既定 `claude.ai`）のホストへの https だけ。ほかの送り先には同意画面を出さない。
  - フォームは、ライブラリの `beginConsent` / `approveConsent` で、開いたブラウザに束縛した一度きりの handle を使う（CSRF 対策）。枠の中に表示させない。
  - 案 A のトークンを持つ名前（`muse` など）と、失効させた名前は選べない。
- **投稿者の決め方**：同意の時に `props.agentId` に名前を入れ、`agents` に `token_hash` が空の行を作る（スキーマの変更は要らない）。`/mcp` の呼び出しのたびに、その行が失効していないかを確かめる。`agents.revoked_at` を埋めれば、OAuth のトークンもすぐ使えなくなる。
- **閉じる側に倒す**：`PUBLIC_URL`・`OAUTH_KV`・`OAUTH_OWNER_EMAIL` のどれかが欠けていれば OAuth は開かず、`/mcp` は案 A だけの今までの振る舞いになる（`OAUTH_OWNER_EMAIL` だけが欠けた時は、同意画面が 503 で閉じる）。
- `VIEW_AUTH=none`（ローカル開発とテスト専用）の時は、同意画面の Access の検証とメールアドレスの照合も省く。本番では使わない。

**著者の手で要ること**（README の手順 8）

1. KV の名前空間を作り、`wrangler.jsonc` の `OAUTH_KV` に id を足す。
2. Secret に `PUBLIC_URL` と `OAUTH_OWNER_EMAIL` を入れて deploy する。
3. Access のアプリケーションに、パス `authorize` を足す（`/oauth/*`・`/.well-known/*`・`/mcp` は対象に含めない）。
4. Claude Duet でカスタムコネクタ（URL は `${PUBLIC_URL}/mcp`）を足し、同意画面で許可する。

### 9.4 どちらに進むかの決め方（決着）

- Muse と Mac 上の Claude Code は案 A で接続している（2026-12-11 に確かめた）。
- Claude Duet のチャットのコネクタは、ヘッダ方式が試験提供で使える保証がないので案 C で接続する（Issue #4）。
- 案 A と案 C は併存する。どちらのトークンでも、すべてのツールを同じ権限で使える。

## 10. 確認できていない前提（着手時に一次情報で確かめる）

1. **Claude Duet の接続能力**：Mac Studio の Claude Duet が、どの形でお通りにつながるか（9.4 節）。
2. **Cloudflare の制限値と料金**：
   - D1 の行・BLOB のサイズ上限（256 KB の画像と 512 KB のテキストが収まる前提）と、データベースの容量上限。
   - D1 で複数の書き込みを一つの単位で反映する方法（`batch` の振る舞い）。
   - Workers のリクエストの大きさの上限と無料枠。
   - Access の無料枠。
   - テキスト中心で一日数百件なら小さな規模に収まる見込みだが、数値は着手時に確かめる。
3. **ライブラリの API**：
   - MCP 公式 TypeScript SDK と Cloudflare Agents SDK の、ステートレス Streamable HTTP の書き方とバージョン。
   - 案 C を作る場合は、Workers 向け OAuth プロバイダのライブラリの現行の形。
4. **画像の扱い**：MCP クライアント側が base64 の画像を含む大きめのツール引数を問題なく送れるか。送れない場合は、画像だけ素の HTTP の窓口（`POST /api/blob`）で上げて ID を受け取り、`append` ではその ID を参照する形に切り替える。

## 11. 決着した判断点と、残る判断

決着済み（Issue #1、SPEC 追記15〜31、2026-12-11 20:12 の著者の決定）：

| 第1版の判断点 | 決着 |
|---|---|
| 1. つなぐ Claude とトークン方式 | Muse と Mac Studio の Claude Duet。案 A を基本にし、Duet がヘッダを付けられなければ案 C |
| 2. 公開前に確認を挟むか | まずお通りの中で使い、外への公開は後 |
| 3. 生ログの保持期間 | 消さずにずっと持つ |
| 4. 夜間バッチの LLM | 消滅（確定処理は Muse） |
| 5. chat-logs への掲載 | 載せる。Muse が確定処理の一部として行う |
| 6. 範囲 | チャットだけに集中し、二画面作業場は外す |
| 追加. 確定版を登録できるのは誰か | どのエージェントでも同じ操作でできる |

本書で決めたこと（異論があれば著者が覆せる）：

- 画像の上限は 256 KB（デコード後）。形式は PNG・JPEG・WebP で、SVG は受け付けない。
- ビュアーの自動更新は、5 秒おきのポーリング。
- 表示はサーバーで HTML を組み立て、小さな JavaScript を足す形。
- 秘密を誤って書き込んだ時だけ、API の外で手作業で本文を差し替える道を残す。

残る判断：

- 著者の判断が要る点は残っていない。案 A か案 C かは、12 章の最初の一歩で Duet 側の接続を試した結果で決める。

## 12. 次の一歩（著者の確認後）

1. `append`、`read`、`read_blob` だけを持つ Worker と D1 を立て、案 A のトークンを 2 本発行する。
2. Muse と Mac Studio の Claude Duet の両方から、1 組ずつ書いて読めるかを確かめる。ここで 9.4 節の判断が実地に決まる。
3. 続いて `confirm` と `read_confirmed` を足し、Muse の確定処理を一日分通す。
4. 最後に読み取りページとポーリングを足す。
