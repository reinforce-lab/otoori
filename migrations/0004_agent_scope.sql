-- お通り：エージェントトークンのスコープ（案1「賢い poll」のための peek 専用トークン）
-- scope = 'full'（既定）：従来どおり全エンドポイント可。
-- scope = 'peek'：GET /api/peek-min のみ可。それ以外は 403。
-- for_agent：peek スコープの時に「自分」として判定するエージェント id（NULL ならトークン自身）。
ALTER TABLE agents ADD COLUMN scope TEXT NOT NULL DEFAULT 'full';
ALTER TABLE agents ADD COLUMN for_agent TEXT;
