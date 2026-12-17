-- Pengaturan runtime yang bisa diubah dari grup, mis. jeda jadwal otomatis (/pause, /resume).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
