-- Media store: images and videos uploaded to this PC (web UI file picker / drag-and-drop, or an
-- agent's upload_media / POST /v1/media). The bytes live in <data dir>/media/<id><ext>; posts
-- reference them as { "mediaId": "med_..." } so they work no matter which device uploaded them.
--
-- Additive only: one new table and an index. Existing rows are unchanged.

CREATE TABLE IF NOT EXISTS media_files (
  id           TEXT PRIMARY KEY,
  workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('image','video')),
  mime_type    TEXT NOT NULL,
  name         TEXT NOT NULL,
  size         INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  width        INTEGER,
  height       INTEGER,
  source       TEXT NOT NULL DEFAULT 'upload', -- upload | url
  source_url   TEXT,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_media_files_workspace ON media_files (workspace_id);
