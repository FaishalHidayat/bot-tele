-- Tahap 3: riwayat pesan per percakapan (konteks LLM) dan pemakaian token harian.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id INTEGER NOT NULL,
  step INTEGER NOT NULL,
  sender TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conv_id, step);

CREATE TABLE IF NOT EXISTS ai_usage (
  date TEXT PRIMARY KEY,           -- tanggal WIB
  tokens INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0
);
