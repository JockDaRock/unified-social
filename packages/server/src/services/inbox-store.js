/**
 * Write normalized inbox items from a provider sync into `inbox_items`.
 *
 * - Comments, replies and mentions are insert-only (a sync never overwrites triage status,
 *   sentiment or drafts of an item that is already there).
 * - Posts (type "post") are upserted: their text, counts, link and image are refreshed on every
 *   sync, but their status is kept.
 * - Items written by the connected account itself (`isOwn`) are stored as status "done", so they
 *   never count as "needs reply".
 *
 * @param {any} db better-sqlite3 database
 * @param {number} accountId
 * @param {object[]} items normalized provider items
 * @param {string} nowIso
 * @returns {{ added: number, updated: number }}
 */
export function storeInboxItems(db, accountId, items, nowIso) {
  const cols = `account_id, type, external_id, external_parent_id, post_external_id, author, author_id, text,
    permalink, received_at, status, is_own, comment_count, like_count, media_url, updated_at`;
  const vals = "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?";
  const insert = db.prepare(
    `INSERT INTO inbox_items (${cols}) VALUES (${vals}) ON CONFLICT(account_id, external_id) DO NOTHING`,
  );
  const upsertPost = db.prepare(
    `INSERT INTO inbox_items (${cols}) VALUES (${vals})
     ON CONFLICT(account_id, external_id) DO UPDATE SET
       text = excluded.text,
       comment_count = COALESCE(excluded.comment_count, comment_count),
       like_count = COALESCE(excluded.like_count, like_count),
       permalink = COALESCE(excluded.permalink, permalink),
       media_url = COALESCE(excluded.media_url, media_url),
       updated_at = excluded.updated_at`,
  );
  const exists = db
    .prepare("SELECT 1 FROM inbox_items WHERE account_id = ? AND external_id = ?")
    .pluck();
  let added = 0;
  let updated = 0;
  db.transaction(() => {
    for (const it of items) {
      const isPost = it.type === "post";
      const had = isPost && exists.get(accountId, it.externalId);
      const r = (isPost ? upsertPost : insert).run(
        accountId,
        it.type,
        it.externalId,
        it.parentExternalId ?? null,
        // A post is the root of its own thread.
        it.postExternalId ?? (isPost ? it.externalId : null),
        it.author ?? null,
        it.authorId ?? null,
        it.text ?? "",
        it.permalink ?? null,
        it.receivedAt ?? nowIso,
        it.isOwn ? "done" : "open",
        it.isOwn ? 1 : 0,
        it.commentCount ?? null,
        it.likeCount ?? null,
        it.mediaUrl ?? null,
        nowIso,
      );
      if (had) updated += r.changes;
      else added += r.changes;
    }
  })();
  return { added, updated };
}
