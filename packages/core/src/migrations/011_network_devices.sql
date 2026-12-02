-- Network mode (LAN access): devices paired with this PC and one-time pairing codes.
-- Only hashes are stored (SHA-256 of the device token / pairing code); the token itself is shown
-- to the device once. Revoking sets revoked_at and the token stops working at once.
--
-- Additive only: two new tables and an index. Existing rows are unchanged.

CREATE TABLE IF NOT EXISTS paired_devices (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   TEXT NOT NULL,
  created_ip   TEXT,
  last_seen_at TEXT,
  last_ip      TEXT,
  user_agent   TEXT,
  revoked_at   TEXT
);

CREATE TABLE IF NOT EXISTS pairing_codes (
  id         INTEGER PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  device_id  INTEGER REFERENCES paired_devices(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_pairing_codes_hash ON pairing_codes (code_hash);
