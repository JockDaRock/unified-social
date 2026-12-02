-- Admin is per-workspace again (Viewer / Editor / Publisher / Admin). Only the installation
-- owner has every workspace automatically. users.global_role and user_invites.global_role are
-- kept as unused columns (additive-only: never dropped) so older backups keep loading.
--
-- Conversion of anyone who was an installation-wide Admin under 015:
--   INSERT a workspace_members row with role 'admin' for every existing workspace, then clear
--   users.global_role. They keep the access they had the moment this migration runs (including
--   later-created workspaces that existed before the upgrade). New workspaces after that need
--   an explicit Admin assignment from the owner.
--
-- Per-workspace 'admin' rows that 015's code remapped to Publisher at read time are left as
-- stored; the app now reads them as Admin again (no UPDATE needed).

INSERT INTO workspace_members (user_id, workspace_id, role, added_by, created_at, updated_at)
SELECT u.id, w.id, 'admin', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users u
CROSS JOIN workspaces w
WHERE u.global_role = 'admin' AND u.is_owner = 0
  AND NOT EXISTS (
    SELECT 1 FROM workspace_members m
    WHERE m.user_id = u.id AND m.workspace_id = w.id
  );

-- Anyone who already had a row in a workspace (any role) keeps that row; if it wasn't 'admin',
-- bump it to 'admin' so they don't lose Admin power in a workspace they already belonged to.
UPDATE workspace_members
SET role = 'admin',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE user_id IN (SELECT id FROM users WHERE global_role = 'admin' AND is_owner = 0)
  AND role <> 'admin';

UPDATE users SET global_role = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE global_role = 'admin' AND is_owner = 0;

-- Pending Admin-of-everything invites become Admin of every current workspace (same idea).
UPDATE user_invites
SET roles = (
      SELECT COALESCE(
        json_group_array(json_object('workspaceId', w.id, 'role', 'admin')),
        '[]'
      )
      FROM workspaces w
    ),
    global_role = NULL
WHERE kind = 'invite' AND global_role = 'admin'
  AND used_at IS NULL AND revoked_at IS NULL;
