-- Posts in the Unified Inbox: the account's own recent posts (and posts other people make on a
-- Facebook Page) are stored as inbox items of type 'post', so comments and replies can be shown
-- threaded under them.
--
-- Additive only: new nullable/defaulted columns and an index. Existing inbox items keep their
-- data; they are all comments, replies or mentions by other people, so is_own defaults to 0.

-- 1 = written by the connected account itself (its own posts and its own replies). Own items never
-- count as "needs reply".
ALTER TABLE inbox_items ADD COLUMN is_own INTEGER NOT NULL DEFAULT 0;
-- Counts as reported by the platform for posts (comments_count / reply_count, like_count).
ALTER TABLE inbox_items ADD COLUMN comment_count INTEGER;
ALTER TABLE inbox_items ADD COLUMN like_count INTEGER;
-- Image URL or thumbnail for a post, when the platform returns one.
ALTER TABLE inbox_items ADD COLUMN media_url TEXT;
-- Last time a sync saw this item (posts are refreshed on every sync to update their counts).
ALTER TABLE inbox_items ADD COLUMN updated_at TEXT;

CREATE INDEX idx_inbox_thread ON inbox_items (account_id, post_external_id);
CREATE INDEX idx_inbox_type ON inbox_items (type);
