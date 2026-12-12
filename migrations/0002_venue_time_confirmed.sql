-- お通り：スキーマの第3版（docs/tech-spec.md 4.3 節）
-- 既存のデータがあっても失敗しないよう、列の追加と索引の追加だけにする。
-- Issue #2：venue（どの会話から来たか）と source_ref（同じ発言を二度記録しないための出所の印）
-- Issue #5：話した時刻（なければ届いた時刻）で並べる索引と、確定した時点の head の seq
-- Issue #6：確定版の各版に、その日の要点まとめと全体メモリ

ALTER TABLE messages ADD COLUMN venue TEXT;          -- 例：'Muse / 執筆サイドチャット'。古い投稿は NULL のまま
ALTER TABLE messages ADD COLUMN source_ref TEXT;     -- 投稿者が付ける出所の印。同じ投稿者で同じ値は二度入らない

CREATE UNIQUE INDEX messages_source_ref ON messages(posted_by, source_ref) WHERE source_ref IS NOT NULL;
-- 閲覧ページの並び順・confirm の範囲・read の occurred_range はこの式で引く（式はコードと一字一句同じにする）
CREATE INDEX messages_time ON messages(coalesce(occurred_at, received_at), seq);

ALTER TABLE confirmed_logs ADD COLUMN head_seq INTEGER;    -- 確定した時点の板全体の最新 seq。これより大きい seq がその範囲にあれば、確定後に届いた分
ALTER TABLE confirmed_logs ADD COLUMN summary TEXT;        -- その日の要点まとめ（Markdown）
ALTER TABLE confirmed_logs ADD COLUMN global_memory TEXT;  -- その確定時点の全体メモリ（Markdown）
