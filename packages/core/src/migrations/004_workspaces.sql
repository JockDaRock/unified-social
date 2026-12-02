-- Workspaces: each one has its own social accounts, posts, inbox, analytics, topics, audit
-- trail and agent (MCP) key. Developer apps (BYO Meta/X keys) and the vault stay per install.
--
-- Additive only. Every existing row is assigned to workspace 1 ("Default"), so data and vault
-- secrets from earlier versions are kept exactly as they were (no secrets are rewritten).
-- The workspace_id columns have no SQL foreign key because SQLite cannot add a REFERENCES
-- column with a non-NULL default; the server deletes a workspace's rows explicitly.

CREATE TABLE workspaces (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);
CREATE UNIQUE INDEX idx_workspaces_name ON workspaces (lower(name));

INSERT INTO workspaces (id, name, color) VALUES (1, 'Default', '#7c5cff');

ALTER TABLE social_accounts   ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE posts             ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE topics            ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE trend_signals     ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE influencers       ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE oauth_states      ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE oauth_discoveries ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1;
-- NULL = install-wide event (developer apps, settings, external API calls, workspace deletion).
ALTER TABLE audit_events      ADD COLUMN workspace_id INTEGER;
UPDATE audit_events SET workspace_id = 1;

CREATE INDEX idx_accounts_workspace ON social_accounts (workspace_id);
CREATE INDEX idx_posts_workspace ON posts (workspace_id);
CREATE INDEX idx_topics_workspace ON topics (workspace_id);
CREATE INDEX idx_audit_workspace ON audit_events (workspace_id, id);
