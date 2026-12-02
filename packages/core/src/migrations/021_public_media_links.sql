-- Public media links: short-lived, signed URLs that let a platform which downloads media by URL
-- (Instagram's image_url / video_url) fetch one stored file from this installation's public
-- address. Links are minted when a post is actually being published (never at draft, approve or
-- schedule time), expire after a few hours, and are revoked once the platform has the file.
--
-- Additive only: one new table and two indexes. Existing rows are unchanged.

CREATE TABLE IF NOT EXISTS public_media_links (
  id             TEXT PRIMARY KEY,           -- random, also part of the signed token
  media_id       TEXT NOT NULL,              -- media_files.id (no FK: the link outliving a deleted file just 404s)
  workspace_id   INTEGER,
  rendition      TEXT NOT NULL DEFAULT 'original', -- original | jpeg (converted copy for Instagram)
  purpose        TEXT NOT NULL,              -- e.g. instagram.publish
  variant_id     INTEGER,                    -- post_variants.id being published, when known
  expires_at     TEXT NOT NULL,
  revoked_at     TEXT,
  created_at     TEXT NOT NULL,
  access_count   INTEGER NOT NULL DEFAULT 0,
  last_access_at TEXT,
  last_access_ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_public_media_links_variant ON public_media_links (variant_id);
CREATE INDEX IF NOT EXISTS idx_public_media_links_expires ON public_media_links (expires_at);
