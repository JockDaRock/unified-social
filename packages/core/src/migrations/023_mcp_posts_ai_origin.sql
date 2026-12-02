-- Posts drafted through MCP with a personal token were stored with origin 'user' (the token's
-- user), so the board didn't tag them "AI". MCP drafts now always get origin 'agent:mcp'; this
-- relabels the existing ones. Label only: content, status, schedule, variants, campaigns, jobs and
-- the attribution columns (created_by_user_id, created_by_actor, created_via) are untouched, so
-- user analytics still credit the user.
--
-- Exactly the rows with origin = 'user' AND created_via = 'mcp'. Each relabel is logged in the
-- audit log (action post.origin_relabel) with the post id before the update.

INSERT INTO audit_events (actor, action, resource, detail, workspace_id)
SELECT 'system', 'post.origin_relabel', 'post:' || id,
       json_object('from', origin, 'to', 'agent:mcp', 'reason', 'mcp draft (migration 023)'),
       workspace_id
  FROM posts
 WHERE origin = 'user' AND created_via = 'mcp';

UPDATE posts SET origin = 'agent:mcp' WHERE origin = 'user' AND created_via = 'mcp';
