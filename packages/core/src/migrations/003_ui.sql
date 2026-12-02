-- UI v2: AI inbox classification and per-kind topics (trend topics vs influencer subjects).
ALTER TABLE inbox_items ADD COLUMN intent TEXT;
ALTER TABLE inbox_items ADD COLUMN classified_by TEXT;
ALTER TABLE topics ADD COLUMN kind TEXT NOT NULL DEFAULT 'trend';
ALTER TABLE topics ADD COLUMN created_at TEXT;
CREATE INDEX IF NOT EXISTS idx_topics_kind ON topics(kind);
