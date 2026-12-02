-- Soft-delete for users (owner-only). Keeps the row so audit_events.user_id and any future
-- references stay valid; posts/campaigns use TEXT actors and are never cascaded.
-- Additive only: two nullable columns. The username is freed on delete by renaming the row so
-- the same username can be invited again. See packages/server/src/services/users.js deleteUser.

ALTER TABLE users ADD COLUMN deleted_at TEXT;
ALTER TABLE users ADD COLUMN former_username TEXT;
