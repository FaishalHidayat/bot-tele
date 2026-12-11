-- Skema awal (sama dengan schema.sql versi pertama). Aman dijalankan ulang.
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scenario TEXT NOT NULL,
  bot_a TEXT NOT NULL,
  bot_b TEXT NOT NULL,
  step INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  started_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS seen_updates (
  bot TEXT NOT NULL,
  update_id INTEGER NOT NULL,
  PRIMARY KEY (bot, update_id)
);

CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT,
  time TEXT,
  template TEXT,
  message TEXT,
  sender TEXT,
  destination TEXT,
  conv_id INTEGER,
  step INTEGER,
  status TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_log_created ON log(created_at);
