-- Bright Data (opt-in, paid, third-party public data). Additive only.

-- Per-topic opt-in (owner only). Off by default because every run is billed per record.
ALTER TABLE topics ADD COLUMN bd_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE topics ADD COLUMN last_bd_at TEXT;

-- Creators tracked through Bright Data: daily auto-refresh is a separate owner opt-in.
ALTER TABLE influencers ADD COLUMN bd_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE influencers ADD COLUMN last_bd_at TEXT;

-- One row per Bright Data collection (a trigger and its snapshot). The background job runner
-- polls these; HTTP requests never wait for Bright Data.
CREATE TABLE IF NOT EXISTS brightdata_runs (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL DEFAULT 1,
  kind TEXT NOT NULL,                 -- trend | creator_search | creator
  platform TEXT NOT NULL,             -- tiktok | reddit | linkedin | facebook
  topic_id INTEGER REFERENCES topics(id) ON DELETE CASCADE,
  influencer_id INTEGER REFERENCES influencers(id) ON DELETE CASCADE,
  term TEXT,
  target_url TEXT,
  dataset_id TEXT NOT NULL,
  discover_by TEXT,
  snapshot_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued', -- queued | running | processed | failed | timeout
  max_records INTEGER NOT NULL,
  estimate_usd REAL NOT NULL DEFAULT 0,
  records INTEGER,
  cost_usd REAL,
  error TEXT,
  polls INTEGER NOT NULL DEFAULT 0,
  actor TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_brightdata_runs_ws ON brightdata_runs(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS idx_brightdata_runs_status ON brightdata_runs(status);
