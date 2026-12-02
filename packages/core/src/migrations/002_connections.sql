-- Connections, OAuth state and sync bookkeeping for real platform adapters.
-- Additive only (ALTER TABLE ADD COLUMN), so existing data is preserved.
-- Note: the Meta developer app (Facebook + Instagram) is stored under platform 'facebook'.

ALTER TABLE developer_apps ADD COLUMN extra TEXT NOT NULL DEFAULT '{}'; -- e.g. {"configId": "...", "clientType": "public"}
ALTER TABLE developer_apps ADD COLUMN updated_at TEXT;

ALTER TABLE social_accounts ADD COLUMN display_name TEXT;
ALTER TABLE social_accounts ADD COLUMN refresh_token_ref TEXT REFERENCES secrets(id);
ALTER TABLE social_accounts ADD COLUMN meta TEXT NOT NULL DEFAULT '{}';       -- e.g. {"pageId": "..."} for Instagram
ALTER TABLE social_accounts ADD COLUMN sync_state TEXT NOT NULL DEFAULT '{}'; -- e.g. {"mentionsSinceId": "..."}
ALTER TABLE social_accounts ADD COLUMN last_health_at TEXT;
ALTER TABLE social_accounts ADD COLUMN last_error TEXT;
ALTER TABLE social_accounts ADD COLUMN last_sync_at TEXT;

CREATE TABLE oauth_states (
  state         TEXT PRIMARY KEY,
  platform      TEXT NOT NULL,
  code_verifier TEXT,
  redirect_uri  TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);

CREATE TABLE oauth_discoveries (
  id         TEXT PRIMARY KEY,
  platform   TEXT NOT NULL,
  secret_ref TEXT NOT NULL REFERENCES secrets(id), -- JSON list of discovered accounts incl. tokens
  summary    TEXT NOT NULL DEFAULT '[]',            -- same list without tokens
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

ALTER TABLE post_variants ADD COLUMN status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE post_variants ADD COLUMN last_error TEXT;

ALTER TABLE publications ADD COLUMN scheduled_remote INTEGER NOT NULL DEFAULT 0;

ALTER TABLE inbox_items ADD COLUMN post_external_id TEXT;
ALTER TABLE inbox_items ADD COLUMN permalink TEXT;
ALTER TABLE inbox_items ADD COLUMN author_id TEXT;
ALTER TABLE inbox_items ADD COLUMN raw TEXT;

ALTER TABLE reply_drafts ADD COLUMN created_by TEXT NOT NULL DEFAULT 'user';
ALTER TABLE reply_drafts ADD COLUMN external_reply_id TEXT;
ALTER TABLE reply_drafts ADD COLUMN last_error TEXT;

ALTER TABLE usage_ledger ADD COLUMN account_id INTEGER;
ALTER TABLE usage_ledger ADD COLUMN detail TEXT;

CREATE INDEX idx_usage_provider_at ON usage_ledger (provider, at);
CREATE INDEX idx_inbox_status ON inbox_items (status);
