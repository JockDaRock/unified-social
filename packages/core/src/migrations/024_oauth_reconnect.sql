-- Tie an OAuth sign-in to an existing account so Reconnect can update that row in place.
ALTER TABLE oauth_states ADD COLUMN account_id INTEGER REFERENCES social_accounts(id);
