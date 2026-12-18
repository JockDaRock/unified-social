-- Soft delete for posts that already went out (published, or sent to the TikTok inbox).
-- The post disappears from the dashboard, but its variants, publications and metric history stay.
ALTER TABLE posts ADD COLUMN deleted_at TEXT;
