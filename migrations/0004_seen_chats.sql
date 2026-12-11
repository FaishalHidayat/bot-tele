-- Diagnostik: grup lain yang mengirim update ke bot (hanya dicatat, tidak pernah dibalas).
-- Membantu menemukan CHAT_ID yang benar, mis. setelah grup di-upgrade menjadi supergroup.
CREATE TABLE IF NOT EXISTS seen_chats (
  chat_id TEXT PRIMARY KEY,
  type TEXT,
  title TEXT,
  bot TEXT,
  last_seen TEXT NOT NULL DEFAULT (datetime('now'))
);
