-- TikTok Accounts API (TikTok API for Business) tokens, stored beside the Login Kit token
-- on the same social_accounts row. Additive only.
CREATE TABLE IF NOT EXISTS account_api_tokens (
  account_id INTEGER NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  token_ref TEXT REFERENCES secrets(id),
  refresh_token_ref TEXT REFERENCES secrets(id),
  token_expires_at TEXT,
  scopes TEXT,
  open_id TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  last_error TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (account_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_account_api_tokens_exp
  ON account_api_tokens (kind, status, token_expires_at);
