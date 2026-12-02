-- Shared accounts: one connected platform account can appear in more than one workspace
-- ("Duplicate to workspace…"). social_accounts.workspace_id stays the account's home workspace;
-- each extra workspace is a row here. There is still exactly one social_accounts row per
-- platform account, so its tokens, sync cursors, inbox and analytics exist once and are shared:
-- a token refresh or reconnect applies everywhere and paid API calls are made once.
--
-- Additive only: a new table, an index and a view. Existing rows are unchanged.

CREATE TABLE IF NOT EXISTS account_workspaces (
  account_id   INTEGER NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by   TEXT,
  PRIMARY KEY (account_id, workspace_id)
);
CREATE INDEX IF NOT EXISTS idx_account_workspaces_ws ON account_workspaces (workspace_id);

-- Every (account, workspace) pair an account is visible in; is_home = 1 for its home workspace.
CREATE VIEW IF NOT EXISTS account_members AS
  SELECT id AS account_id, workspace_id, 1 AS is_home FROM social_accounts
  UNION ALL
  SELECT account_id, workspace_id, 0 AS is_home FROM account_workspaces;
