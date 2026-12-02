-- Which connector an account was connected with ("meta", "x", "instagram_login"). Instagram can
-- now come from two connectors (Facebook Login or Instagram Login). Additive only: existing rows
-- keep NULL, which means "the platform's original connector" (Meta for facebook/instagram, X for x).
ALTER TABLE social_accounts ADD COLUMN connector TEXT;
CREATE INDEX IF NOT EXISTS idx_accounts_connector ON social_accounts(connector);
