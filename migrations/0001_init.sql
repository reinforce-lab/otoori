-- お通り：初期スキーマ（docs/tech-spec.md 4.3 節）
-- 生ログ（messages）は追記のみ。API に UPDATE / DELETE はない。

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
  first_seq    INTEGER,
  last_seq     INTEGER,
  UNIQUE (posted_by, idem_key)
);

-- 生ログ。追記のみで、UPDATE も DELETE もしない
CREATE TABLE messages (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  posted_by    TEXT NOT NULL REFERENCES agents(id),
  received_at  TEXT NOT NULL,            -- UTC
  occurred_at  TEXT,                     -- UTC
  speaker      TEXT NOT NULL CHECK (speaker IN ('human','agent','other')),
  heading      TEXT,                     -- 節目にだけ入る
  body         TEXT NOT NULL,
  batch_id     TEXT NOT NULL REFERENCES batches(id)
);
CREATE INDEX messages_received ON messages(received_at);
CREATE INDEX messages_poster ON messages(posted_by, seq);
CREATE INDEX messages_heading ON messages(seq) WHERE heading IS NOT NULL;
CREATE INDEX messages_batch ON messages(batch_id, seq);
CREATE INDEX messages_poster_time ON messages(posted_by, received_at);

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
