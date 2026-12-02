-- Installation-wide Admin. Admin is no longer a per-workspace assignment: users.global_role =
-- 'admin' grants Admin in every workspace, including ones created later. Viewer, Editor and
-- Publisher stay per workspace in workspace_members. The owner implies everything.
--
-- Additive only: three new nullable columns; nothing is dropped, rewritten or updated.
-- workspace_members rows with role 'admin' written by 014 (never released) are left in place and
-- read as Publisher in that workspace (no silent promotion to all workspaces); the owner can make
-- that person a global Admin explicitly.

ALTER TABLE users ADD COLUMN global_role TEXT CHECK (global_role IS NULL OR global_role = 'admin');

-- An invite can grant global Admin (owner only) instead of / as well as workspace roles.
ALTER TABLE user_invites ADD COLUMN global_role TEXT CHECK (global_role IS NULL OR global_role = 'admin');

-- Personal token restricted to several workspaces: JSON array of ids. NULL = no restriction
-- beyond the legacy single workspace_id column (kept and still honored).
ALTER TABLE api_tokens ADD COLUMN workspace_ids TEXT;
