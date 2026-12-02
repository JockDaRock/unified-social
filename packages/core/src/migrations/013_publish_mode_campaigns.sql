-- 1) Publish option on a post: what Approve does. 'now' = publish immediately on approval,
--    'schedule' = schedule for posts.scheduled_at on approval. NULL (older posts) = infer from
--    scheduled_at (set -> schedule; unset -> the owner must choose before approving).
-- 2) Campaigns: per-workspace planning groups. A post belongs to 0..n campaigns (post_campaigns).
--
-- Additive only: one new nullable column and two new tables. Existing rows are unchanged.

ALTER TABLE posts ADD COLUMN publish_mode TEXT CHECK (publish_mode IN ('now','schedule'));

CREATE TABLE IF NOT EXISTS campaigns (
  id           INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  color        TEXT NOT NULL DEFAULT '#22d3ee',
  starts_on    TEXT, -- YYYY-MM-DD, optional
  ends_on      TEXT, -- YYYY-MM-DD, optional
  brief        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campaigns_workspace ON campaigns (workspace_id, status);

CREATE TABLE IF NOT EXISTS post_campaigns (
  post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  added_by    TEXT NOT NULL,
  added_at    TEXT NOT NULL,
  PRIMARY KEY (post_id, campaign_id)
);
CREATE INDEX IF NOT EXISTS idx_post_campaigns_campaign ON post_campaigns (campaign_id);
