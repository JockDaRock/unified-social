-- Unified Social core data model (single local user).

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL -- JSON
);

CREATE TABLE secrets (
  id         TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  iv         BLOB NOT NULL,
  tag        BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE brands (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  accent     TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE developer_apps (
  id           INTEGER PRIMARY KEY,
  platform     TEXT NOT NULL UNIQUE
               CHECK (platform IN ('x','facebook','instagram','linkedin','tiktok','reddit','brightdata')),
  client_id    TEXT,
  secret_ref   TEXT REFERENCES secrets(id),
  redirect_uri TEXT,
  tier         TEXT, -- e.g. 'tiktok_unaudited', 'tiktok_audited', 'linkedin_dev', 'linkedin_standard'
  enabled      INTEGER NOT NULL DEFAULT 1,
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE social_accounts (
  id               INTEGER PRIMARY KEY,
  brand_id         INTEGER REFERENCES brands(id) ON DELETE SET NULL,
  platform         TEXT NOT NULL,
  developer_app_id INTEGER REFERENCES developer_apps(id),
  external_id      TEXT NOT NULL,
  handle           TEXT,
  capabilities     TEXT NOT NULL DEFAULT '[]', -- JSON array
  token_ref        TEXT REFERENCES secrets(id),
  scopes           TEXT,
  status           TEXT NOT NULL DEFAULT 'connected',
  token_expires_at TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (platform, external_id)
);

CREATE TABLE posts (
  id         INTEGER PRIMARY KEY,
  brand_id   INTEGER REFERENCES brands(id) ON DELETE SET NULL,
  status     TEXT NOT NULL DEFAULT 'draft'
             CHECK (status IN ('suggested','draft','pending','approved','scheduled','publishing','published','failed','missed','cancelled')),
  origin     TEXT NOT NULL DEFAULT 'user', -- user | agent:<token name> | ai
  content    TEXT NOT NULL DEFAULT '',
  scheduled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE post_variants (
  id         INTEGER PRIMARY KEY,
  post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  text       TEXT NOT NULL DEFAULT '',
  media      TEXT NOT NULL DEFAULT '[]', -- JSON
  options    TEXT NOT NULL DEFAULT '{}', -- JSON (e.g. tiktok privacy, fb native schedule)
  validation TEXT NOT NULL DEFAULT '[]'  -- JSON
);

CREATE TABLE publications (
  id               INTEGER PRIMARY KEY,
  variant_id       INTEGER NOT NULL REFERENCES post_variants(id) ON DELETE CASCADE,
  external_post_id TEXT,
  url              TEXT,
  published_at     TEXT
);

CREATE TABLE approvals (
  id           INTEGER PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('post','reply_draft')),
  subject_id   INTEGER NOT NULL,
  requested_by TEXT NOT NULL,
  decision     TEXT CHECK (decision IN ('approved','rejected')),
  decided_at   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE inbox_items (
  id                 INTEGER PRIMARY KEY,
  account_id         INTEGER NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  type               TEXT NOT NULL, -- comment | reply | mention
  external_id        TEXT NOT NULL,
  external_parent_id TEXT,
  author             TEXT,
  text               TEXT,
  sentiment          TEXT,
  priority           TEXT,
  status             TEXT NOT NULL DEFAULT 'open',
  received_at        TEXT,
  UNIQUE (account_id, external_id)
);

CREATE TABLE reply_drafts (
  id            INTEGER PRIMARY KEY,
  inbox_item_id INTEGER NOT NULL REFERENCES inbox_items(id) ON DELETE CASCADE,
  text          TEXT NOT NULL,
  tone          TEXT,
  model         TEXT,
  status        TEXT NOT NULL DEFAULT 'draft',
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE metric_snapshots (
  id          INTEGER PRIMARY KEY,
  target_type TEXT NOT NULL, -- account | post
  target_id   INTEGER NOT NULL,
  metric      TEXT NOT NULL,
  date        TEXT NOT NULL,
  value       REAL NOT NULL,
  source      TEXT NOT NULL,
  UNIQUE (target_type, target_id, metric, date)
);

CREATE TABLE topics (
  id       INTEGER PRIMARY KEY,
  name     TEXT NOT NULL,
  keywords TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE trend_signals (
  id        INTEGER PRIMARY KEY,
  topic_id  INTEGER REFERENCES topics(id) ON DELETE CASCADE,
  label     TEXT NOT NULL,
  volume    REAL,
  momentum  REAL,
  source    TEXT NOT NULL,
  captured_at TEXT NOT NULL
);

CREATE TABLE influencers (
  id        INTEGER PRIMARY KEY,
  name      TEXT,
  handles   TEXT NOT NULL DEFAULT '{}', -- JSON platform -> handle
  followers INTEGER,
  eng_rate  REAL,
  source    TEXT NOT NULL
);

CREATE TABLE agent_tokens (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT '[]',
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at TEXT,
  revoked_at   TEXT
);

CREATE TABLE audit_events (
  id       INTEGER PRIMARY KEY,
  actor    TEXT NOT NULL,
  action   TEXT NOT NULL,
  resource TEXT,
  detail   TEXT, -- JSON
  at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE usage_ledger (
  id        INTEGER PRIMARY KEY,
  provider  TEXT NOT NULL,
  operation TEXT NOT NULL,
  units     REAL NOT NULL,
  unit_cost REAL,
  cost      REAL,
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE jobs (
  id              INTEGER PRIMARY KEY,
  type            TEXT NOT NULL,
  payload         TEXT NOT NULL DEFAULT '{}',
  run_at          TEXT NOT NULL,
  state           TEXT NOT NULL DEFAULT 'queued'
                  CHECK (state IN ('queued','running','done','failed','missed','cancelled')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  max_attempts    INTEGER NOT NULL DEFAULT 3,
  idempotency_key TEXT UNIQUE,
  last_error      TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX idx_jobs_due ON jobs (state, run_at);
CREATE INDEX idx_posts_status ON posts (status);
