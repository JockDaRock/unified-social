-- Additive: daily YouTube Data API quota counters (videos.insert bucket and general units).
-- Days are YYYY-MM-DD in America/Los_Angeles (quota resets at midnight Pacific Time).

CREATE TABLE IF NOT EXISTS api_quota_usage (
  provider TEXT NOT NULL,
  bucket   TEXT NOT NULL,
  day      TEXT NOT NULL,
  units    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider, bucket, day)
);
