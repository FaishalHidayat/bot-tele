-- Tahap 1: kolom untuk deteksi percakapan macet, pembersihan seen_updates,
-- serta kolom mode/skenario agar laporan tidak perlu mem-parsing teks.
ALTER TABLE conversations ADD COLUMN updated_at TEXT;
ALTER TABLE conversations ADD COLUMN mode TEXT NOT NULL DEFAULT 'template';
ALTER TABLE seen_updates ADD COLUMN created_at TEXT;
ALTER TABLE log ADD COLUMN mode TEXT NOT NULL DEFAULT 'template';
ALTER TABLE log ADD COLUMN scenario TEXT;
CREATE INDEX IF NOT EXISTS idx_conv_status ON conversations(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_log_date ON log(date);
