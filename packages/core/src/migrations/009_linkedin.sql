-- LinkedIn. Additive only.

-- Developer apps for connectors whose app platform is not in developer_apps' CHECK list
-- (e.g. "linkedin_cma": LinkedIn requires the Community Management API on its own app, so a
-- LinkedIn user can have two apps). SQLite can't alter a CHECK constraint without rebuilding the
-- table (unsafe with foreign keys on), so these live in their own table with the same columns.
-- Accounts from these apps have developer_app_id = NULL and are tied to the app via
-- social_accounts.connector.
CREATE TABLE IF NOT EXISTS connector_apps (
  id INTEGER PRIMARY KEY,
  platform TEXT NOT NULL UNIQUE,      -- the connector's appPlatform, e.g. linkedin_cma
  client_id TEXT,
  secret_ref TEXT REFERENCES secrets(id),
  redirect_uri TEXT,
  extra TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);
