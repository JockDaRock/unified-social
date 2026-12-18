-- LinkedIn Page mentions (posts and inbox replies).
--
-- Additive only: two new columns with a default and one new table. Existing posts, variants and
-- reply drafts get '[]' (no mentions) and publish exactly as before.

-- JSON list of Page mentions in this variant's text:
--   [{ "text": "@Cisco", "start": 7, "length": 6, "urn": "urn:li:organization:1063", "name": "Cisco", "type": "organization" }]
-- start/length are UTF-16 offsets into post_variants.text. Rendered to LinkedIn little text at publish.
ALTER TABLE post_variants ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]';

-- Same list for an inbox reply draft, rendered to Comments API message.attributes when sent.
ALTER TABLE reply_drafts ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]';

-- LinkedIn Pages looked up in a workspace. A mention may only use a Page that was resolved here
-- (so a made-up URN can't be saved), and the list doubles as "recently mentioned Pages".
CREATE TABLE IF NOT EXISTS linkedin_mention_pages (
  workspace_id  INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  urn           TEXT NOT NULL,
  name          TEXT NOT NULL, -- exact localizedName, as LinkedIn needs it in the mention
  vanity        TEXT,
  url           TEXT,
  account_id    INTEGER,       -- account whose token resolved it
  resolved_at   TEXT NOT NULL,
  last_used_at  TEXT,          -- last time a saved post or reply mentioned it
  use_count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, urn)
);
