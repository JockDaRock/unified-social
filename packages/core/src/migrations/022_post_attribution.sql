-- Post attribution: who created, approved and published (or scheduled) each post, and through
-- which channel (dashboard, api, mcp). Feeds Analytics > By user.
--
-- Additive only: new nullable columns on posts plus one index. Existing columns (status, content,
-- schedule, updated_at, ...) are never changed. Existing posts are backfilled from the audit log
-- (and posts.origin for the creator); anything the log can't tell stays NULL and the post is marked
-- attribution_source = 'unknown'.
--
-- "Responsible" for a post = the user who last approved it (Approve applies publish now /
-- schedule). For scheduled posts that is the approver, never the job runner ("system").
-- Personal API/MCP tokens act as their user. Workspace agent-key drafts are credited to the
-- installation owner as creator (created_by_actor keeps "agent:<name>"); agent keys can't approve.

ALTER TABLE posts ADD COLUMN created_by_user_id   INTEGER;
ALTER TABLE posts ADD COLUMN created_by_actor     TEXT; -- e.g. user, user:sam, agent:mcp, ai
ALTER TABLE posts ADD COLUMN created_via          TEXT; -- dashboard | api | mcp | app
ALTER TABLE posts ADD COLUMN approved_by_user_id  INTEGER;
ALTER TABLE posts ADD COLUMN approved_by_actor    TEXT; -- audit actor, e.g. user, user:sam, device:2
ALTER TABLE posts ADD COLUMN approved_at          TEXT;
ALTER TABLE posts ADD COLUMN approved_via         TEXT;
ALTER TABLE posts ADD COLUMN published_by_user_id INTEGER;
ALTER TABLE posts ADD COLUMN published_by_actor   TEXT;
ALTER TABLE posts ADD COLUMN published_via        TEXT;
ALTER TABLE posts ADD COLUMN publish_action       TEXT; -- now | schedule (the last one applied)
ALTER TABLE posts ADD COLUMN publish_requested_at TEXT; -- when publish now / schedule was applied
ALTER TABLE posts ADD COLUMN attribution_source   TEXT; -- live | audit | unknown

CREATE INDEX IF NOT EXISTS idx_posts_approved_by ON posts (workspace_id, approved_by_user_id);

-- ---- backfill ----------------------------------------------------------------------------------
-- Post events from the audit log, with the acting user resolved:
--   audit user_id (recorded since migration 014) > actor "user"/"device:N" (the owner) >
--   actor "user:<name>" (username, or former_username of a deleted user). Agent keys: no user.
CREATE TEMP TABLE _ua_ev AS
SELECT e.id,
       CAST(substr(e.resource, 6) AS INTEGER) AS post_id,
       e.action,
       e.actor,
       e.at,
       CASE
         WHEN e.user_id IS NOT NULL THEN e.user_id
         WHEN e.actor = 'user' OR e.actor LIKE 'device:%' THEN (SELECT id FROM users WHERE is_owner = 1)
         WHEN e.actor LIKE 'user:%' THEN (
           SELECT u.id FROM users u
            WHERE u.username = substr(e.actor, 6) OR u.former_username = substr(e.actor, 6)
            ORDER BY (u.deleted_at IS NULL) DESC, u.id LIMIT 1)
         ELSE NULL
       END AS uid,
       CASE
         WHEN e.actor = 'agent:mcp' THEN 'mcp'
         WHEN e.actor LIKE 'agent:%' THEN 'api'
         WHEN e.token_id IS NOT NULL THEN 'api'
         ELSE 'dashboard'
       END AS via
  FROM audit_events e
 WHERE e.resource LIKE 'post:%'
   AND substr(e.resource, 6) <> '' AND substr(e.resource, 6) NOT GLOB '*[^0-9]*'
   AND e.action IN ('post.create_draft', 'post.approve', 'post.schedule', 'post.publish_now');
CREATE INDEX _ua_ev_post ON _ua_ev (post_id, action, id);

-- Creator: the first create_draft event, else posts.origin (the creating actor). Agent-key
-- drafts (actor/origin "agent:<name>") are credited to the owner.
UPDATE posts SET
  created_by_actor = COALESCE(
    (SELECT actor FROM _ua_ev e WHERE e.post_id = posts.id AND e.action = 'post.create_draft' ORDER BY e.id LIMIT 1),
    posts.origin),
  created_by_user_id = COALESCE(
    (SELECT CASE WHEN e.actor LIKE 'agent:%' THEN (SELECT id FROM users WHERE is_owner = 1) ELSE e.uid END
       FROM _ua_ev e WHERE e.post_id = posts.id AND e.action = 'post.create_draft' ORDER BY e.id LIMIT 1),
    CASE
      WHEN posts.origin = 'user' OR posts.origin LIKE 'device:%' OR posts.origin LIKE 'agent:%' THEN (SELECT id FROM users WHERE is_owner = 1)
      WHEN posts.origin LIKE 'user:%' THEN (
        SELECT u.id FROM users u
         WHERE u.username = substr(posts.origin, 6) OR u.former_username = substr(posts.origin, 6)
         ORDER BY (u.deleted_at IS NULL) DESC, u.id LIMIT 1)
    END),
  created_via = COALESCE(
    (SELECT via FROM _ua_ev e WHERE e.post_id = posts.id AND e.action = 'post.create_draft' ORDER BY e.id LIMIT 1),
    CASE
      WHEN posts.origin = 'agent:mcp' THEN 'mcp'
      WHEN posts.origin LIKE 'agent:%' THEN 'api'
      WHEN posts.origin = 'ai' THEN 'app'
      WHEN posts.origin = 'user' OR posts.origin LIKE 'device:%' OR posts.origin LIKE 'user:%' THEN 'dashboard'
    END);

-- Approver: the LAST approve event (the approval that applied publish now / schedule).
UPDATE posts SET
  approved_by_user_id = (SELECT uid   FROM _ua_ev e WHERE e.post_id = posts.id AND e.action = 'post.approve' ORDER BY e.id DESC LIMIT 1),
  approved_by_actor   = (SELECT actor FROM _ua_ev e WHERE e.post_id = posts.id AND e.action = 'post.approve' ORDER BY e.id DESC LIMIT 1),
  approved_via        = (SELECT via   FROM _ua_ev e WHERE e.post_id = posts.id AND e.action = 'post.approve' ORDER BY e.id DESC LIMIT 1),
  approved_at = COALESCE(
    (SELECT at FROM _ua_ev e WHERE e.post_id = posts.id AND e.action = 'post.approve' ORDER BY e.id DESC LIMIT 1),
    (SELECT decided_at FROM approvals a WHERE a.subject_type = 'post' AND a.subject_id = posts.id AND a.decision = 'approved' ORDER BY a.id DESC LIMIT 1));

-- Publisher: the last "publish now" or "schedule" action (never the job runner).
UPDATE posts SET
  published_by_user_id = (SELECT uid   FROM _ua_ev e WHERE e.post_id = posts.id AND e.action IN ('post.schedule','post.publish_now') ORDER BY e.id DESC LIMIT 1),
  published_by_actor   = (SELECT actor FROM _ua_ev e WHERE e.post_id = posts.id AND e.action IN ('post.schedule','post.publish_now') ORDER BY e.id DESC LIMIT 1),
  published_via        = (SELECT via   FROM _ua_ev e WHERE e.post_id = posts.id AND e.action IN ('post.schedule','post.publish_now') ORDER BY e.id DESC LIMIT 1),
  publish_requested_at = (SELECT at    FROM _ua_ev e WHERE e.post_id = posts.id AND e.action IN ('post.schedule','post.publish_now') ORDER BY e.id DESC LIMIT 1),
  publish_action = (SELECT CASE e.action WHEN 'post.schedule' THEN 'schedule' ELSE 'now' END
                      FROM _ua_ev e WHERE e.post_id = posts.id AND e.action IN ('post.schedule','post.publish_now') ORDER BY e.id DESC LIMIT 1);

-- 'audit' when the log names who is responsible (or, for never-approved posts, who created it);
-- 'unknown' otherwise. Never-approved drafts have nobody responsible yet.
UPDATE posts SET attribution_source = CASE
  WHEN approved_by_user_id IS NOT NULL OR published_by_user_id IS NOT NULL THEN 'audit'
  WHEN approved_at IS NULL AND status IN ('suggested','draft','pending') AND created_by_user_id IS NOT NULL THEN 'audit'
  ELSE 'unknown'
END;

DROP TABLE _ua_ev;
