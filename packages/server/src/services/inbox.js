import { getProvider } from "@unified-social/providers";
import { badRequest, notFound, conflict } from "./http-errors.js";
import { storeInboxItems } from "./inbox-store.js";
import { createMentionsService } from "./mentions.js";

const iso = (d) => new Date(d).toISOString();

/**
 * SQL condition ({i} = inbox_items alias): an item someone is waiting on a reply for. It is by
 * someone else, still open, has no reply sent from Unified Social, and the account has not
 * answered it on the platform either (an own reply whose parent is this item).
 */
const NEEDS_REPLY_SQL = `({i}.is_own = 0 AND {i}.status = 'open'
  AND {i}.type IN ('comment', 'reply', 'mention', 'post')
  AND NOT EXISTS (SELECT 1 FROM reply_drafts d WHERE d.inbox_item_id = {i}.id AND d.status = 'sent')
  AND NOT EXISTS (SELECT 1 FROM inbox_items o WHERE o.account_id = {i}.account_id
    AND o.external_parent_id = {i}.external_id AND o.is_own = 1))`;

const needsReply = (alias) => NEEDS_REPLY_SQL.replaceAll("{i}", alias);

const SELECT_ITEM = `SELECT i.*, a.platform, a.handle AS account_handle, a.display_name AS account_name,
   (SELECT v.text FROM publications p JOIN post_variants v ON v.id = p.variant_id
     WHERE p.external_post_id = i.post_external_id AND v.account_id = i.account_id LIMIT 1) AS post_text,
   (SELECT v.post_id FROM publications p JOIN post_variants v ON v.id = p.variant_id
     WHERE p.external_post_id = i.post_external_id AND v.account_id = i.account_id LIMIT 1) AS post_id,
   (SELECT COUNT(*) FROM inbox_items j WHERE j.account_id = i.account_id AND j.author_id IS NOT NULL
     AND j.author_id = i.author_id AND j.id <> i.id) AS prior_interactions,
   CASE WHEN i.type = 'post' THEN (SELECT COUNT(*) FROM inbox_items c WHERE c.account_id = i.account_id
     AND c.post_external_id = i.external_id AND c.type <> 'post') END AS thread_count,
   CASE WHEN i.type = 'post' THEN (SELECT COUNT(*) FROM inbox_items c WHERE c.account_id = i.account_id
     AND c.post_external_id = i.external_id AND c.type <> 'post'
     AND ${needsReply("c")}) END AS thread_needs_reply,
   CASE WHEN ${needsReply("i")} THEN 1 ELSE 0 END AS needs_reply
 FROM inbox_items i JOIN social_accounts a ON a.id = i.account_id`;

/** Inbox sync (comments, replies, mentions) and approval-gated replies. */
export function createInboxService({
  db,
  connections,
  audit,
  now,
  mentions: mentionsSvc = createMentionsService({ db, connections, now }),
}) {
  const parseMentions = (s) => mentionsSvc.parseStored(s);
  const draftOut = (d) => (d ? { ...d, mentions: parseMentions(d.mentions) } : d);
  const droppedByDraft = new Map();
  /** Workspace a mention lookup is checked against: the caller's, else the account's home. */
  const wsOfItem = (item, workspaceId) =>
    workspaceId ??
    db
      .prepare("SELECT workspace_id FROM social_accounts WHERE id = ?")
      .pluck()
      .get(item.account_id);
  const platformOfItem = (item) =>
    db.prepare("SELECT platform FROM social_accounts WHERE id = ?").pluck().get(item.account_id);
  const draftsOf = db.prepare(
    "SELECT * FROM reply_drafts WHERE inbox_item_id = ? ORDER BY id DESC",
  );
  const present = ({ raw: _raw, ...i }) => ({
    ...i,
    is_own: Boolean(i.is_own),
    needs_reply: Boolean(i.needs_reply),
    drafts: draftsOf.all(i.id).map(draftOut),
  });

  async function syncAccount(accountId) {
    const ac = connections.accountContext(accountId);
    // Don't call the provider (or its token endpoint) for an account that needs a reconnect.
    if (ac.account.status === "needs_reauth") return { accountId, skipped: "needs_reauth" };
    const adapter = getProvider(ac.account.platform);
    try {
      const { items, syncState, skipped } = await adapter.fetchInbox(ac);
      const { added, updated } = storeInboxItems(db, accountId, items, iso(now()));
      connections.saveSyncState(accountId, syncState ?? {});
      const posts = items.filter((i) => i.type === "post").length;
      audit({
        actor: "system",
        action: "sync.inbox",
        resource: `account:${accountId}`,
        detail: { fetched: items.length, added, updated, posts, ...(skipped ? { skipped } : {}) },
      });
      return { accountId, fetched: items.length, added, updated, posts, skipped: skipped ?? [] };
    } catch (err) {
      if (err.kind === "auth") {
        connections.markError(accountId, err);
        err.permanent = true; // retrying won't help until the account is reconnected
      }
      throw err;
    }
  }

  /**
   * Inbox of one workspace (items belong to the workspace of their account).
   * @param {{ status?: string, type?: string, platform?: string, accountId?: number,
   *   postExternalId?: string, limit?: number, workspaceId: number }} q
   *   type: all | post | comment | reply | mention | needs_reply. "needs_reply" is open comments,
   *   replies, mentions and posts by other people that have no sent reply; own items never count.
   */
  function list({
    status = "open",
    type = "all",
    platform,
    accountId,
    postExternalId,
    limit = 100,
    workspaceId,
  } = {}) {
    if (workspaceId == null) throw new Error("inbox.list needs a workspaceId");
    const where = ["a.id IN (SELECT account_id FROM account_members WHERE workspace_id = ?)"];
    const args = [workspaceId];
    if (type === "needs_reply") {
      where.push(needsReply("i"));
    } else {
      if (status !== "all") {
        where.push("i.status = ?");
        args.push(status);
      }
      if (type && type !== "all") {
        where.push("i.type = ?");
        args.push(type);
      }
    }
    if (platform) {
      where.push("a.platform = ?");
      args.push(platform);
    }
    if (accountId) {
      where.push("i.account_id = ?");
      args.push(accountId);
    }
    if (postExternalId) {
      where.push("i.post_external_id = ?");
      args.push(postExternalId);
    }
    return db
      .prepare(`${SELECT_ITEM} WHERE ${where.join(" AND ")} ORDER BY i.received_at DESC LIMIT ?`)
      .all(...args, limit)
      .map(present);
  }

  /** Counts for the filter chips, over the same workspace (and optional platform/account). */
  function counts({ workspaceId, platform, accountId } = {}) {
    const where = ["a.id IN (SELECT account_id FROM account_members WHERE workspace_id = ?)"];
    const args = [workspaceId];
    if (platform) {
      where.push("a.platform = ?");
      args.push(platform);
    }
    if (accountId) {
      where.push("i.account_id = ?");
      args.push(accountId);
    }
    return db
      .prepare(
        `SELECT COUNT(*) AS "all",
           SUM(i.type = 'post') AS posts,
           SUM(i.type = 'mention') AS mentions,
           SUM(CASE WHEN ${needsReply("i")} THEN 1 ELSE 0 END) AS needs_reply
         FROM inbox_items i JOIN social_accounts a ON a.id = i.account_id WHERE ${where.join(" AND ")}`,
      )
      .all(...args)
      .map((r) => ({
        all: r.all ?? 0,
        posts: r.posts ?? 0,
        mentions: r.mentions ?? 0,
        needsReply: r.needs_reply ?? 0,
      }))[0];
  }

  /**
   * A post with its comments and replies as a tree. `id` may be the post itself or any comment
   * or reply in its thread. When the post was never synced (older comments), a stub with the
   * text of the matching published post is returned with `synthetic: true`.
   */
  function thread(id) {
    const item = db.prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id);
    if (!item) throw notFound(`Inbox item ${id} not found`);
    const key = item.type === "post" ? item.external_id : item.post_external_id;
    if (!key) {
      const one = present(item);
      return {
        post: null,
        focusId: item.id,
        comments: [{ ...one, replies: [] }],
        count: 1,
        needsReply: one.needs_reply,
      };
    }
    const postRow =
      item.type === "post"
        ? item
        : db
            .prepare(
              `${SELECT_ITEM} WHERE i.account_id = ? AND i.external_id = ? AND i.type = 'post'`,
            )
            .get(item.account_id, key);
    const post = postRow
      ? present(postRow)
      : {
          id: null,
          synthetic: true,
          type: "post",
          is_own: 1,
          account_id: item.account_id,
          platform: item.platform,
          account_handle: item.account_handle,
          account_name: item.account_name,
          external_id: key,
          text: item.post_text ?? null,
          post_id: item.post_id ?? null,
          permalink: null,
          comment_count: null,
          drafts: [],
        };
    const rows = db
      .prepare(
        `${SELECT_ITEM} WHERE i.account_id = ? AND i.post_external_id = ? AND i.type <> 'post'
         ORDER BY i.received_at ASC, i.id ASC`,
      )
      .all(item.account_id, key)
      .map((r) => ({ ...present(r), replies: [] }));
    const byExt = new Map(rows.map((r) => [r.external_id, r]));
    const roots = [];
    for (const r of rows) {
      const parent =
        r.external_parent_id && r.external_parent_id !== key && byExt.get(r.external_parent_id);
      if (parent && parent !== r) parent.replies.push(r);
      else roots.push(r);
    }
    return {
      post,
      focusId: item.id,
      comments: roots,
      count: rows.length,
      needsReply: rows.filter((r) => r.needs_reply).length + (post.needs_reply ? 1 : 0),
    };
  }

  function setStatus(id, status, principal) {
    const r = db.prepare("UPDATE inbox_items SET status = ? WHERE id = ?").run(status, id);
    if (!r.changes) throw notFound(`Inbox item ${id} not found`);
    audit({
      actor: principal.actor,
      action: "inbox.status",
      resource: `inbox:${id}`,
      detail: { status },
    });
    return db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(id);
  }

  function createDraft(itemId, { text, tone, mentions }, principal, workspaceId) {
    const item = db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(itemId);
    if (!item) throw notFound(`Inbox item ${itemId} not found`);
    if (item.type === "post" && item.is_own)
      throw badRequest("This is your own post. Reply to a comment on it instead.");
    const wid = wsOfItem(item, workspaceId);
    const norm = mentionsSvc.normalize(mentions ?? [], text, {
      platform: platformOfItem(item),
      workspaceId: wid,
      strict: true,
      where: "reply",
    });
    if (norm.mentions.length) mentionsSvc.markUsed(wid, norm.mentions);
    const info = db
      .prepare(
        "INSERT INTO reply_drafts (inbox_item_id, text, tone, status, created_by, mentions) VALUES (?, ?, ?, 'draft', ?, ?)",
      )
      .run(itemId, text, tone ?? null, principal.actor, JSON.stringify(norm.mentions));
    audit({ actor: principal.actor, action: "reply.create_draft", resource: `inbox:${itemId}` });
    return draftOut(
      db.prepare("SELECT * FROM reply_drafts WHERE id = ?").get(info.lastInsertRowid),
    );
  }

  function updateDraft(draftId, { text, mentions }, principal, workspaceId) {
    const d = db.prepare("SELECT * FROM reply_drafts WHERE id = ?").get(draftId);
    if (!d) throw notFound(`Reply draft ${draftId} not found`);
    if (d.status !== "draft") throw conflict(`Reply draft ${draftId} is ${d.status}`);
    const item = db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(d.inbox_item_id);
    const wid = wsOfItem(item, workspaceId);
    const platform = platformOfItem(item);
    let norm;
    if (mentions !== undefined)
      norm = mentionsSvc.normalize(mentions ?? [], text, {
        platform,
        workspaceId: wid,
        strict: true,
        where: "reply",
      });
    else
      norm = mentionsSvc.normalize(parseMentions(d.mentions), text, {
        platform,
        workspaceId: wid,
        strict: false,
        where: "reply",
      });
    if (norm.mentions.length) mentionsSvc.markUsed(wid, norm.mentions);
    if (norm.dropped.length) droppedByDraft.set(draftId, norm.dropped);
    else droppedByDraft.delete(draftId);
    db.prepare("UPDATE reply_drafts SET text = ?, mentions = ? WHERE id = ?").run(
      text,
      JSON.stringify(norm.mentions),
      draftId,
    );
    audit({ actor: principal.actor, action: "reply.update_draft", resource: `reply:${draftId}` });
    const out = draftOut(db.prepare("SELECT * FROM reply_drafts WHERE id = ?").get(draftId));
    const dropped = droppedByDraft.get(draftId);
    return dropped?.length ? { ...out, droppedMentions: dropped } : out;
  }

  /** Owner approves the draft and it is sent immediately. */
  async function approveAndSend(draftId, principal) {
    const d = db.prepare("SELECT * FROM reply_drafts WHERE id = ?").get(draftId);
    if (!d) throw notFound(`Reply draft ${draftId} not found`);
    if (d.status !== "draft" && d.status !== "failed")
      throw conflict(`Reply draft ${draftId} is ${d.status}`);
    if (!d.text.trim()) throw badRequest("Reply text is empty");
    {
      const it = db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(d.inbox_item_id);
      const stale =
        platformOfItem(it) === "linkedin"
          ? mentionsSvc.staleProblems(d.text, parseMentions(d.mentions))
          : [];
      if (stale.length) throw badRequest(stale.join(" ").replace(/post/g, "reply"));
    }
    const item = db.prepare("SELECT * FROM inbox_items WHERE id = ?").get(d.inbox_item_id);
    db.prepare(
      "INSERT INTO approvals (subject_type, subject_id, requested_by, decision, decided_at) VALUES ('reply_draft', ?, ?, 'approved', ?)",
    ).run(draftId, d.created_by, iso(now()));
    audit({ actor: principal.actor, action: "reply.approve", resource: `reply:${draftId}` });
    const ac = connections.accountContext(item.account_id);
    const adapter = getProvider(ac.account.platform);
    try {
      const out = await adapter.reply(
        ac,
        {
          type: item.type,
          externalId: item.external_id,
          parentExternalId: item.external_parent_id,
          postExternalId: item.post_external_id ?? null,
        },
        d.text,
        { mentions: parseMentions(d.mentions) },
      );
      db.prepare(
        "UPDATE reply_drafts SET status = 'sent', external_reply_id = ?, last_error = NULL WHERE id = ?",
      ).run(out.externalId, draftId);
      db.prepare("UPDATE inbox_items SET status = 'replied' WHERE id = ?").run(item.id);
      audit({
        actor: "system",
        action: "reply.sent",
        resource: `reply:${draftId}`,
        detail: { platform: ac.account.platform, externalId: out.externalId },
      });
      return draftOut(db.prepare("SELECT * FROM reply_drafts WHERE id = ?").get(draftId));
    } catch (err) {
      db.prepare("UPDATE reply_drafts SET status = 'failed', last_error = ? WHERE id = ?").run(
        String(err.message).slice(0, 500),
        draftId,
      );
      if (err.kind === "auth") connections.markError(item.account_id, err);
      throw err;
    }
  }

  function getItem(id) {
    const i = db
      .prepare(
        `SELECT i.*, a.platform,
           (SELECT v.text FROM publications p JOIN post_variants v ON v.id = p.variant_id
             WHERE p.external_post_id = i.post_external_id AND v.account_id = i.account_id LIMIT 1) AS post_text
         FROM inbox_items i JOIN social_accounts a ON a.id = i.account_id WHERE i.id = ?`,
      )
      .get(id);
    if (!i) throw notFound(`Inbox item ${id} not found`);
    return i;
  }

  /**
   * Platform moderation for a comment (YouTube hold / approve / reject).
   * Local status follows: held, open (approved), rejected.
   */
  async function moderate(id, action, principal) {
    const item = getItem(id);
    if (!["comment", "reply"].includes(item.type))
      throw badRequest("Only comments and replies can be moderated on the platform.");
    const ac = connections.accountContext(item.account_id);
    const adapter = getProvider(ac.account.platform);
    if (!adapter.moderate)
      throw badRequest(`${ac.account.platform} does not support comment moderation.`);
    const status = await adapter.moderate(
      ac,
      { externalId: item.external_id, type: item.type },
      action,
    );
    const local = action === "hold" ? "held" : action === "reject" ? "rejected" : "open";
    db.prepare("UPDATE inbox_items SET status = ? WHERE id = ?").run(local, item.id);
    audit({
      actor: principal.actor,
      action: "inbox.moderate",
      resource: `inbox:${id}`,
      detail: { action, platform: ac.account.platform, remoteStatus: status ?? null },
    });
    return { ...getItem(id), moderation: action, remoteStatus: status ?? null };
  }

  return {
    getItem,
    syncAccount,
    list,
    counts,
    thread,
    setStatus,
    createDraft,
    updateDraft,
    approveAndSend,
    moderate,
  };
}
