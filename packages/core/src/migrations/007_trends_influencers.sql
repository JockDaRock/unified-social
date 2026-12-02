-- Trends & Influencers collectors (additive only).

-- Per-topic collector settings. X search is billed, so it is opt-in per topic (owner only).
-- Instagram hashtag search is free and on by default when a Facebook Login IG account exists.
ALTER TABLE topics ADD COLUMN x_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE topics ADD COLUMN ig_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE topics ADD COLUMN last_ig_at TEXT;
ALTER TABLE topics ADD COLUMN last_x_at TEXT;
ALTER TABLE topics ADD COLUMN last_error TEXT;

-- One row per (topic term, source) per refresh: the history behind momentum and sparklines.
CREATE TABLE IF NOT EXISTS trend_snapshots (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL DEFAULT 1,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  source TEXT NOT NULL,             -- x_search | ig_hashtag
  volume INTEGER NOT NULL DEFAULT 0, -- x: posts in the last 7 days; ig: likes+comments on top media
  volume_kind TEXT NOT NULL,        -- posts | engagement
  series TEXT,                      -- JSON [{start, count}] daily buckets (X counts)
  captured_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trend_snapshots_topic ON trend_snapshots(topic_id, term, source, captured_at);

-- Top posts seen for a topic term (latest capture wins).
CREATE TABLE IF NOT EXISTS trend_posts (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL DEFAULT 1,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  source TEXT NOT NULL,
  platform TEXT NOT NULL,
  external_id TEXT NOT NULL,
  author_name TEXT,
  author_handle TEXT,
  author_external_id TEXT,
  author_followers INTEGER,
  text TEXT,
  url TEXT,
  media_url TEXT,
  is_video INTEGER NOT NULL DEFAULT 0,
  views INTEGER,
  likes INTEGER,
  comments INTEGER,
  posted_at TEXT,
  captured_at TEXT NOT NULL,
  UNIQUE (topic_id, platform, external_id)
);

-- Instagram: "a maximum of 30 unique hashtags within a 7 day period" per IG user. Tracked locally.
CREATE TABLE IF NOT EXISTS ig_hashtag_usage (
  account_id INTEGER NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
  hashtag TEXT NOT NULL,
  hashtag_id TEXT,
  first_queried_at TEXT NOT NULL,
  last_queried_at TEXT NOT NULL,
  PRIMARY KEY (account_id, hashtag)
);

-- Content ideas for a topic (in-app AI or an agent). Sending one creates a 'suggested' post.
CREATE TABLE IF NOT EXISTS trend_ideas (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL DEFAULT 1,
  topic_id INTEGER REFERENCES topics(id) ON DELETE CASCADE,
  term TEXT,
  format TEXT,
  title TEXT NOT NULL,
  hook TEXT,
  content TEXT NOT NULL,
  platforms TEXT NOT NULL DEFAULT '[]',
  origin TEXT NOT NULL DEFAULT 'ai',
  post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

-- Influencers: the 001 table gains per-platform identity and profile fields.
ALTER TABLE influencers ADD COLUMN platform TEXT;
ALTER TABLE influencers ADD COLUMN handle TEXT;
ALTER TABLE influencers ADD COLUMN external_id TEXT;
ALTER TABLE influencers ADD COLUMN bio TEXT;
ALTER TABLE influencers ADD COLUMN location TEXT;
ALTER TABLE influencers ADD COLUMN url TEXT;
ALTER TABLE influencers ADD COLUMN media_count INTEGER;
ALTER TABLE influencers ADD COLUMN tracked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE influencers ADD COLUMN refreshed_at TEXT;
ALTER TABLE influencers ADD COLUMN created_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_influencers_identity
  ON influencers(workspace_id, platform, handle) WHERE platform IS NOT NULL;

-- Which subjects (topics of kind 'influencer') a creator was found for.
CREATE TABLE IF NOT EXISTS influencer_subjects (
  influencer_id INTEGER NOT NULL REFERENCES influencers(id) ON DELETE CASCADE,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  found_at TEXT NOT NULL,
  PRIMARY KEY (influencer_id, topic_id)
);

CREATE TABLE IF NOT EXISTS influencer_posts (
  id INTEGER PRIMARY KEY,
  influencer_id INTEGER NOT NULL REFERENCES influencers(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  text TEXT,
  url TEXT,
  media_url TEXT,
  is_video INTEGER NOT NULL DEFAULT 0,
  views INTEGER,
  likes INTEGER,
  comments INTEGER,
  posted_at TEXT,
  captured_at TEXT NOT NULL,
  UNIQUE (influencer_id, external_id)
);

-- Suggested engagement replies (draft only). Queueing one creates a draft post; nothing is sent.
CREATE TABLE IF NOT EXISTS engagement_suggestions (
  id INTEGER PRIMARY KEY,
  influencer_post_id INTEGER NOT NULL REFERENCES influencer_posts(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'ai',
  post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
