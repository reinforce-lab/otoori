-- お通り：閲覧ページの「今見ている位置」と「画面を動かす指示」（SPEC 追記47、docs/tech-spec.md 4.3 節・7.5 節）
-- 新しい表を一つ足すだけで、既存の表には触れない。
-- 一行が、開いている閲覧ページ（ブラウザのタブ）一枚。client_id はページの JavaScript がタブごとに作る。
-- 「今見ている位置」は、最後に著者が操作した画面（interacted_at が一番新しい行）とする。

CREATE TABLE view_clients (
  client_id     TEXT PRIMARY KEY,   -- タブごとの印（sessionStorage に置く。読み込み直しても同じ）
  device        TEXT NOT NULL,      -- 'Mac' / 'iPhone' / 'iPad' / 'Android' / 'Windows' / 'Linux' / 'その他'（ページの見立て）
  page          TEXT NOT NULL,      -- 'latest'（最新の流れ）/ 'around'（投稿の位置で開いた）/ 'at'（さかのぼり）
  mode          TEXT NOT NULL,      -- 'single'（一本の流れ）/ 'columns'（会話ごとの列）
  visible       TEXT NOT NULL,      -- 画面に出ている投稿の seq（表示の上から順、JSON 配列、100 件まで）
  at_end        INTEGER NOT NULL,   -- 1：一番下（最新）を見ていて、新着に追従している
  reported_at   TEXT NOT NULL,      -- 最後に位置が届いた時刻（UTC）
  interacted_at TEXT NOT NULL,      -- 最後に著者がこの画面を操作した時刻（スクロール・表示の切り替え・開いた・前面に出した）
  goto_seq      INTEGER,            -- エージェントからの「この投稿を出して」。画面が受け取ったら消える
  goto_id       TEXT,
  goto_at       TEXT
);

-- 「最後に操作された画面」を一行の読み取りで引くため
CREATE INDEX view_clients_interacted ON view_clients(interacted_at);
