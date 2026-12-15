-- 'news:MATCH' / 'news:TEAM' / 'news:OTHER' / 'x:<user_id>' ごとの送信済み最新 ID
CREATE TABLE cursors (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- key は '{YYYY-MM-DD}_{対戦相手}'
CREATE TABLE match_threads (
  key TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL
);

-- ジョブの重複実行を防ぐ排他。expires_at は epoch ミリ秒
CREATE TABLE leases (
  name TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
