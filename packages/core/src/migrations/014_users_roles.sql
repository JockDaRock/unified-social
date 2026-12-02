-- Multi-user accounts with per-workspace roles, sessions, personal API tokens and invites.
--
-- Additive only: new tables, new nullable columns on audit_events, and one owner row created
-- from the existing installation. No existing table is dropped or rewritten and no id changes.
-- The owner keeps every current access path (loopback token, LAN devices, agent keys) and has
-- no password until they choose to set one.

CREATE TABLE IF NOT EXISTS users (
  id                  INTEGER PRIMARY KEY,
  username            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name        TEXT,
  email               TEXT,
  is_owner            INTEGER NOT NULL DEFAULT 0,
  password_hash       TEXT,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  failed_logins       INTEGER NOT NULL DEFAULT 0,
  locked_until        TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  last_login_at       TEXT,
  password_changed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_one_owner ON users (is_owner) WHERE is_owner = 1;

INSERT INTO users (username, display_name, is_owner, created_at, updated_at)
SELECT 'owner', 'Owner', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM users WHERE is_owner = 1);

-- Role per workspace. The owner needs no rows here (owner is above every workspace role).
CREATE TABLE IF NOT EXISTS workspace_members (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'publisher', 'admin')),
  added_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, workspace_id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_members_ws ON workspace_members (workspace_id);

-- Browser sessions (httpOnly cookie). Only SHA-256 hashes of the session and CSRF tokens.
CREATE TABLE IF NOT EXISTS user_sessions (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  csrf_hash    TEXT NOT NULL,
  via          TEXT,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  last_seen_at TEXT,
  ip           TEXT,
  user_agent   TEXT,
  revoked_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);

-- Personal API / MCP tokens. scopes: JSON array (preset or capability names). Effective access is
-- scopes ∩ the owner's current role, checked on every request.
CREATE TABLE IF NOT EXISTS api_tokens (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT '["full"]',
  workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT,
  last_used_at TEXT,
  last_used_ip TEXT,
  revoked_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens (user_id);

-- Invite links/codes (kind 'invite') and owner-issued password resets (kind 'reset').
-- roles: JSON [{ "workspaceId": 1, "role": "editor" }].
CREATE TABLE IF NOT EXISTS user_invites (
  id         INTEGER PRIMARY KEY,
  code_hash  TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL DEFAULT 'invite' CHECK (kind IN ('invite', 'reset')),
  user_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  roles      TEXT NOT NULL DEFAULT '[]',
  note       TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TEXT
);

-- Who did it: the signed-in user and, for personal tokens, which token. NULL for older events
-- and for workspace agent keys (their actor stays "agent:<name>").
ALTER TABLE audit_events ADD COLUMN user_id INTEGER;
ALTER TABLE audit_events ADD COLUMN token_id INTEGER;
