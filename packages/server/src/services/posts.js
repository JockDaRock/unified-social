import fs from "node:fs";
import path from "node:path";
import { CANCEL_JOB_SET, scheduleJob } from "@unified-social/jobs";
import { getProvider, tiktokDirect, tiktokBusinessPublish } from "@unified-social/providers";

/** TikTok Accounts API status follow-ups: every 3 minutes (post ids can take up to 3), 12 times. */
const TT_FOLLOW_UP_MS = 3 * 60_000;
const TT_FOLLOW_UP_MAX = 12;
import { badRequest, notFound, conflict, HttpError } from "./http-errors.js";
import { missingText, storedContent } from "@unified-social/core/post-text";

const iso = (d) => new Date(d).toISOString();
const EDITABLE_BY_AGENT = new Set(["suggested", "draft"]);
const EDITABLE_BY_OWNER = new Set([
  "suggested",
  "draft",
  "pending",
  "approved",
  "missed",
  "failed",
  "cancelled",
]);
const APPROVABLE = new Set(["suggested", "draft", "pending", "missed", "failed"]);

/**
 * Posts, per-account variants, approval and publishing.
 * Guardrail: nothing is published unless the post carries an owner approval. Agents (MCP) can only
 * create and edit drafts; approve / schedule / publish are owner-only routes, and publishVariant
 * re-checks the approval at publish time.
 */
/** Is `p` a readable file on this PC? */
const fileExists = (p) => {
  try {
    return fs.statSync(path.resolve(p)).isFile();
  } catch {
    return false;
  }
};
const baseName = (p) => String(p).split(/[\\/]/).pop();
export const missingPathMessage = (p) =>
  `Media file not found on the PC running Unified Social: ${p}. Local paths are read on that PC, so a file on another computer (e.g. your Mac) can't be used. Upload it first (MCP upload_media with dataBase64 or an https url, or POST /v1/media) and pass { "type": "image", "mediaId": "med_..." } instead.`;

/**
 * Who acted, for post attribution: the user behind the request (sessions, paired devices and the
 * owner key are the owner; personal API/MCP tokens are their user; workspace agent keys have no
 * user) and the channel (dashboard | api | mcp, set by the server on the principal).
 */
export function who(principal) {
  const userId = principal?.role === "agent" ? null : (principal?.userId ?? null);
  const via =
    principal?.channel ??
    (principal?.actor === "agent:mcp" ? "mcp" : principal?.role === "agent" ? "api" : "dashboard");
  return { userId, via };
}

/**
 * posts.origin: who drafted the content, for the board's "AI" tag and the editor note. Anything
 * drafted through MCP is AI-drafted ("agent:mcp"), whatever credential the agent used; with a
 * personal token the attribution columns (created_by_user_id / created_by_actor) still credit the
 * user, and the request keeps that user's role. Origin drives labels only, never permissions.
 */
export function originOf(principal) {
  const actor = principal?.actor ?? "user";
  if (actor === "ai" || actor.startsWith("agent")) return actor;
  return who(principal).via === "mcp" ? "agent:mcp" : actor;
}

export function createPostsService({ db, connections, audit, now, sleep, media, publicMedia }) {
  /** What adapters' validate() may need to know beyond the variant itself. */
  const validateCtx = (connector, account) => ({
    publicMedia: publicMedia ? publicMedia.available() : false,
    connector: connector ?? null,
    // The target account's meta (e.g. TikTok posting mode) and granted scopes.
    account: account
      ? {
          meta:
            typeof account.meta === "string"
              ? JSON.parse(account.meta || "{}")
              : (account.meta ?? {}),
          scopes: account.scopes ?? null,
          businessScopes:
            account.businessScopes !== undefined
              ? account.businessScopes
              : account.id != null && account.platform === "tiktok"
                ? connections.businessScopesOf(account.id)
                : null,
        }
      : null,
  });
  const ownerId = () => db.prepare("SELECT id FROM users WHERE is_owner = 1").pluck().get() ?? null;
  /** who(), with an owner principal that carries no user id (internal callers) mapped to the owner. */
  const actorOf = (principal) => {
    const w = who(principal);
    if (w.userId == null && principal?.role === "owner") w.userId = ownerId();
    return w;
  };
  /**
   * Creator credit: the acting user; workspace agent-key drafts are credited to the installation
   * owner (who runs the agents). created_by_actor keeps "agent:<name>" so they stay identifiable.
   * Agent keys still can't approve, so this never makes an agent key responsible for a post.
   */
  const creatorOf = (principal) =>
    principal?.role === "agent" ? ownerId() : actorOf(principal).userId;
  /** Record who hit publish now / scheduled the post (never the job runner). */
  function markPublisher(id, principal, action) {
    const w = actorOf(principal);
    db.prepare(
      "UPDATE posts SET published_by_user_id = ?, published_by_actor = ?, published_via = ?, publish_action = ?, publish_requested_at = ? WHERE id = ?",
    ).run(w.userId, principal.actor, w.via, action, iso(now()), id);
  }
  /**
   * Stored post media -> what the adapters read: uploaded files ({ mediaId }) become local files
   * in the media store. Missing files are kept (and flagged) so validation can report them.
   */
  const resolveMedia = (items) =>
    (items ?? []).map((m) => {
      if (!m.mediaId) return m;
      const file = media?.pathOf(m.mediaId);
      return file ? { ...m, path: file } : { ...m, missing: true };
    });
  /** Media for API reads: flags files the PC can't read (uploads deleted, paths from another computer). */
  const annotateMedia = (items) =>
    (items ?? []).map((m) => {
      if (m.mediaId) return { ...m, missing: !media?.pathOf(m.mediaId) };
      if (m.path && !m.url) return { ...m, missing: !fileExists(m.path) };
      return m;
    });
  const mediaErrors = (items) =>
    items
      .filter((m) => m.missing)
      .map((m) =>
        m.mediaId
          ? `Uploaded media ${m.name ?? m.mediaId} is missing from this PC's media store; remove it and upload it again.`
          : `Media file isn't on this PC: ${baseName(m.path)}. Replace it with an upload.`,
      );

  // ---- reads ------------------------------------------------------------------------------
  function variantsOf(postId) {
    return db
      .prepare(
        `SELECT v.*, a.platform, a.handle, a.display_name, a.connector, a.meta AS account_meta, a.scopes AS account_scopes, (SELECT t.scopes FROM account_api_tokens t WHERE t.account_id = a.id AND t.kind = 'tiktok_business' AND t.token_ref IS NOT NULL AND t.status != 'needs_reauth') AS business_scopes, (SELECT COUNT(*) FROM account_api_tokens t WHERE t.account_id = a.id AND t.kind = 'tiktok_business' AND t.token_ref IS NOT NULL AND t.status != 'needs_reauth') AS business_linked FROM post_variants v JOIN social_accounts a ON a.id = v.account_id WHERE v.post_id = ? ORDER BY v.id`,
      )
      .all(postId)
      .map((v) => ({
        id: v.id,
        accountId: v.account_id,
        platform: v.platform,
        account: v.handle ?? v.display_name,
        text: v.text,
        media: annotateMedia(JSON.parse(v.media)),
        options: JSON.parse(v.options),
        // Stored checks plus a live one: a file can go missing after the draft was saved.
        validation: [
          ...new Set([...mediaErrors(annotateMedia(JSON.parse(v.media))), ...savedOrLive(v)]),
        ],
        status: v.status,
        lastError: v.last_error,
        ...(v.platform === "tiktok"
          ? {
              tiktokPostMode: tiktokDirect.resolvePostMode({
                meta: JSON.parse(v.account_meta || "{}"),
                scopes: v.account_scopes,
                businessScopes: v.business_linked ? (v.business_scopes ?? "") : null,
              }),
            }
          : {}),
        publication:
          db
            .prepare("SELECT * FROM publications WHERE variant_id = ? ORDER BY id DESC")
            .get(v.id) ?? null,
      }));
  }

  /**
   * Saved validation, or a fresh run for adapters whose checks depend on the installation's
   * current state (Instagram: is it publicly hosted so uploads can get a public link?).
   */
  function savedOrLive(v) {
    const adapter = getProvider(v.platform);
    if (!adapter?.revalidateOnRead || !adapter.validate) return JSON.parse(v.validation);
    const options = JSON.parse(v.options);
    const media = annotateMedia(resolveMedia(JSON.parse(v.media)));
    return adapter.validate(
      withOptions({ text: v.text, link: options.link, media }, options),
      validateCtx(v.connector, {
        meta: v.account_meta,
        scopes: v.account_scopes,
        businessScopes: v.business_linked ? (v.business_scopes ?? "") : null,
      }),
    );
  }

  function getPost(id) {
    const p = db.prepare("SELECT * FROM posts WHERE id = ?").get(id);
    if (!p) throw notFound(`Post ${id} not found`);
    const approval = db
      .prepare(
        "SELECT * FROM approvals WHERE subject_type = 'post' AND subject_id = ? ORDER BY id DESC",
      )
      .get(id);
    return {
      ...p,
      variants: variantsOf(id),
      campaigns: campaignsOf(id),
      approval: approval ?? null,
    };
  }

  /** Campaigns a post belongs to (0..n), for chips and filters. */
  function campaignsOf(postId) {
    return db
      .prepare(
        "SELECT c.id, c.name, c.color, c.status FROM post_campaigns pc JOIN campaigns c ON c.id = pc.campaign_id WHERE pc.post_id = ? ORDER BY c.name COLLATE NOCASE",
      )
      .all(postId);
  }

  /**
   * Replace a post's campaigns. Every id must be a campaign in the post's workspace. Campaign
   * tags are planning data: changing them never touches the post's status, approval or schedule,
   * so any post (draft, scheduled, published) can be added to or removed from campaigns.
   */
  function setCampaigns(id, campaignIds, principal) {
    const p = db.prepare("SELECT id, workspace_id FROM posts WHERE id = ?").get(id);
    if (!p) throw notFound(`Post ${id} not found`);
    if (!Array.isArray(campaignIds)) throw badRequest("campaignIds must be an array of ids.");
    const ids = [...new Set(campaignIds.map(Number))];
    for (const cid of ids) {
      const c = db.prepare("SELECT workspace_id FROM campaigns WHERE id = ?").get(cid);
      if (!Number.isInteger(cid) || !c || c.workspace_id !== p.workspace_id)
        throw badRequest(
          `Campaign ${cid} was not found in this workspace. Use list_campaigns (MCP) or GET /v1/campaigns for valid ids.`,
        );
    }
    const before = campaignsOf(id).map((c) => c.id);
    const added = ids.filter((x) => !before.includes(x));
    const removed = before.filter((x) => !ids.includes(x));
    if (!added.length && !removed.length) return getPost(id);
    db.transaction(() => {
      for (const cid of removed)
        db.prepare("DELETE FROM post_campaigns WHERE post_id = ? AND campaign_id = ?").run(id, cid);
      for (const cid of added)
        db.prepare(
          "INSERT INTO post_campaigns (post_id, campaign_id, added_by, added_at) VALUES (?, ?, ?, ?)",
        ).run(id, cid, principal.actor, iso(now()));
    })();
    audit({
      actor: principal.actor,
      action: "post.set_campaigns",
      resource: `post:${id}`,
      detail: { added, removed },
    });
    return getPost(id);
  }

  /** @param {{ status?: string, campaignId?: number, workspaceId: number }} opts */
  function listPosts({ status, campaignId, workspaceId } = {}) {
    if (workspaceId == null) throw new Error("listPosts needs a workspaceId");
    const where = ["workspace_id = ?"];
    const args = [workspaceId];
    if (status) where.push("status = ?") && args.push(status);
    if (campaignId != null)
      where.push("id IN (SELECT post_id FROM post_campaigns WHERE campaign_id = ?)") &&
        args.push(Number(campaignId));
    const rows = db
      .prepare(`SELECT * FROM posts WHERE ${where.join(" AND ")} ORDER BY id DESC`)
      .all(...args);
    return rows.map((p) => ({ ...p, variants: variantsOf(p.id), campaigns: campaignsOf(p.id) }));
  }

  // ---- drafts -----------------------------------------------------------------------------
  /**
   * One media item from a create/update body. `mediaId` must be an upload in this workspace;
   * `path` must be a file on this PC: agents get a clear error otherwise (so they learn to upload),
   * the owner's save keeps the item but its validation blocks approval until it is replaced.
   */
  function normMedia(m, principal, workspaceId) {
    if (m.mediaId) {
      let info;
      try {
        info = media.get(m.mediaId, workspaceId);
      } catch {
        throw badRequest(
          `Media ${m.mediaId} was not found in this workspace. Upload it with upload_media (MCP) or POST /v1/media first.`,
        );
      }
      return {
        type: info.type,
        mediaId: info.mediaId,
        mimeType: info.mimeType,
        name: info.name,
        size: info.size,
        ...(info.width ? { width: info.width, height: info.height } : {}),
        ...(info.durationMs ? { durationMs: info.durationMs } : {}),
        altText: m.altText ?? undefined,
      };
    }
    if (m.path && !m.url && !fileExists(m.path) && principal?.role === "agent")
      throw badRequest(missingPathMessage(m.path));
    return {
      type: m.type,
      url: m.url ?? undefined,
      path: m.url ? undefined : (m.path ?? undefined),
      altText: m.altText ?? undefined,
    };
  }

  const OPTION_KEYS = [
    "title",
    "description",
    "tags",
    "categoryId",
    "privacy",
    "privacyStatus",
    "madeForKids",
    "containsSyntheticMedia",
    "short",
    "shorts",
    "thumbnailMediaId",
    "notifySubscribers",
    // TikTok Direct Post settings: { privacyLevel, allowComment, allowDuet, allowStitch,
    // commercialContent, yourBrand, brandedContent, isAigc } (providers/src/tiktok/direct.js)
    "tiktok",
  ];
  function collectOptions(v) {
    const options = {
      link: v.link ?? v.options?.link ?? null,
      nativeSchedule: v.nativeSchedule !== false && v.options?.nativeSchedule !== false,
      ...(v.options && typeof v.options === "object" ? v.options : {}),
    };
    for (const k of OPTION_KEYS) if (v[k] !== undefined) options[k] = v[k];
    if (options.privacy && !options.privacyStatus) options.privacyStatus = options.privacy;
    if (options.short != null && options.shorts == null) options.shorts = options.short;
    return options;
  }
  function withOptions(variant, options) {
    const out = { ...variant, options };
    if (options.thumbnailMediaId) {
      const thumb = resolveMedia([{ type: "image", mediaId: options.thumbnailMediaId }])[0];
      if (thumb?.path) out.thumbnailPath = thumb.path;
    }
    return out;
  }

  function normVariant(v, content, workspaceId, principal) {
    const acc = connections.getAccountRow(v.accountId);
    // A post can only target accounts of its own workspace (home or shared into it).
    if (!connections.isMember(acc.id, workspaceId))
      throw badRequest(`Account ${v.accountId} is not in this workspace`);
    if (acc.status === "disconnected") throw badRequest(`Account ${v.accountId} is disconnected`);
    const variant = {
      text: v.text ?? content ?? "",
      link: v.link ?? null,
      media: (v.media ?? []).map((m) => normMedia(m, principal, workspaceId)),
    };
    const options = collectOptions({ ...v, link: variant.link });
    const adapter = getProvider(acc.platform);
    const resolved = annotateMedia(resolveMedia(variant.media));
    const validation = [
      ...mediaErrors(resolved),
      ...(adapter?.validate
        ? adapter.validate(
            withOptions({ ...variant, media: resolved }, options),
            validateCtx(acc.connector, acc),
          )
        : []),
    ];
    return {
      acc,
      variant,
      validation: [...new Set(validation)],
      options,
    };
  }

  /**
   * Variants of this post that already went out (a publication record that is not just a native
   * schedule, or a published/inbox status). They are history, not draft content: editing the post
   * never deletes or recreates them, so the post still knows what was published and where.
   */
  function publishedVariants(postId) {
    return db
      .prepare(
        "SELECT v.id, v.account_id FROM post_variants v WHERE v.post_id = ? AND (v.status IN ('published','inbox') OR EXISTS (SELECT 1 FROM publications p WHERE p.variant_id = v.id AND (p.scheduled_remote = 0 OR p.published_at IS NOT NULL)))",
      )
      .all(postId);
  }

  function writeVariants(postId, variants, content, workspaceId, principal) {
    const kept = publishedVariants(postId);
    const keptAccounts = new Set(kept.map((k) => k.account_id));
    db.prepare(
      `DELETE FROM post_variants WHERE post_id = ? AND id NOT IN (${["0", ...kept.map(() => "?")].join(",")})`,
    ).run(postId, ...kept.map((k) => k.id));
    const seen = new Set();
    for (const v of variants ?? []) {
      if (seen.has(v.accountId)) throw badRequest(`Account ${v.accountId} is listed twice`);
      seen.add(v.accountId);
      // Already published to this account: that variant stays exactly as published.
      if (keptAccounts.has(Number(v.accountId))) continue;
      const n = normVariant(v, content, workspaceId, principal);
      db.prepare(
        "INSERT INTO post_variants (post_id, account_id, text, media, options, validation, status) VALUES (?, ?, ?, ?, ?, ?, 'pending')",
      ).run(
        postId,
        n.acc.id,
        n.variant.text,
        JSON.stringify(n.variant.media),
        JSON.stringify(n.options),
        JSON.stringify(n.validation),
      );
    }
  }

  /** Create a draft in `workspaceId` (an agent's own workspace, or the owner's current one). */
  /** Stored publish option; a suggested time with no explicit option means "schedule". */
  function normMode(mode, scheduledAt) {
    if (mode === undefined || mode === null) return scheduledAt ? "schedule" : null;
    if (mode !== "now" && mode !== "schedule")
      throw badRequest('publishMode must be "now" or "schedule".');
    return mode;
  }
  /** Campaign links inside an open transaction (create): validated like setCampaigns. */
  function setCampaignsQuiet(id, campaignIds, wid, principal) {
    for (const cid of [...new Set(campaignIds.map(Number))]) {
      const c = db.prepare("SELECT workspace_id FROM campaigns WHERE id = ?").get(cid);
      if (!c || c.workspace_id !== wid)
        throw badRequest(
          `Campaign ${cid} was not found in this workspace. Use list_campaigns (MCP) or GET /v1/campaigns for valid ids.`,
        );
      db.prepare(
        "INSERT INTO post_campaigns (post_id, campaign_id, added_by, added_at) VALUES (?, ?, ?, ?)",
      ).run(id, cid, principal.actor, iso(now()));
    }
  }

  /**
   * Text check shared with the editor: the main text may be empty only when every target account
   * has its own text. Returns the main text to store (blank main -> the first target's text).
   */
  function checkText(content, variants) {
    const targets = (variants ?? []).map((v) => ({
      platform: connections.getAccountRow(v.accountId)?.platform,
      text: v.text,
    }));
    const problems = missingText(content, targets);
    if (problems.length) throw badRequest(problems[0]);
    return storedContent(content, targets);
  }

  function createDraft(
    { content: rawContent, variants, scheduledAt, status, publishMode, campaignIds },
    principal,
    workspaceId,
  ) {
    const wid = workspaceId ?? principal.workspaceId;
    if (wid == null) throw new Error("createDraft needs a workspaceId");
    const content = checkText(rawContent, variants);
    const st = status === "suggested" ? "suggested" : "draft";
    const tx = db.transaction(() => {
      const info = db
        .prepare(
          "INSERT INTO posts (content, status, origin, scheduled_at, publish_mode, workspace_id, created_by_user_id, created_by_actor, created_via, attribution_source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'live')",
        )
        .run(
          content,
          st,
          originOf(principal),
          scheduledAt ? iso(scheduledAt) : null,
          normMode(publishMode, scheduledAt),
          wid,
          creatorOf(principal),
          principal.actor,
          actorOf(principal).via,
        );
      const id = Number(info.lastInsertRowid);
      writeVariants(id, variants, content, wid, principal);
      if (campaignIds?.length) setCampaignsQuiet(id, campaignIds, wid, principal);
      return id;
    });
    const id = tx();
    audit({
      actor: principal.actor,
      action: "post.create_draft",
      resource: `post:${id}`,
      detail: { variants: variants?.length ?? 0, campaignIds: campaignIds ?? [] },
    });
    return getPost(id);
  }

  function updateDraft(id, patch, principal) {
    const p = getPost(id);
    const allowed = principal.role === "agent" ? EDITABLE_BY_AGENT : EDITABLE_BY_OWNER;
    if (!allowed.has(p.status)) {
      throw conflict(
        principal.role === "agent"
          ? `Agents can only edit drafts; post ${id} is ${p.status}.`
          : `Post ${id} is ${p.status} and cannot be edited.`,
      );
    }
    const sched =
      patch.scheduledAt === undefined
        ? p.scheduled_at
        : patch.scheduledAt
          ? iso(patch.scheduledAt)
          : null;
    let content = patch.content ?? p.content;
    if (patch.content !== undefined || patch.variants)
      content = checkText(
        content,
        patch.variants ?? p.variants.map((v) => ({ accountId: v.accountId, text: v.text })),
      );
    const tx = db.transaction(() => {
      // Any edit invalidates a previous approval: the post goes back to draft.
      db.prepare(
        "UPDATE posts SET content = ?, scheduled_at = ?, publish_mode = ?, status = CASE WHEN ? IS NOT NULL THEN ? WHEN status = 'suggested' THEN 'suggested' ELSE 'draft' END, updated_at = ? WHERE id = ?",
      ).run(
        content,
        sched,
        patch.publishMode === undefined
          ? patch.scheduledAt
            ? "schedule"
            : p.publish_mode
          : normMode(patch.publishMode, sched),
        patch.status ?? null,
        patch.status ?? null,
        iso(now()),
        id,
      );
      if (patch.variants) writeVariants(id, patch.variants, content, p.workspace_id, principal);
    });
    tx();
    audit({ actor: principal.actor, action: "post.update_draft", resource: `post:${id}` });
    return getPost(id);
  }

  // ---- approval / scheduling / publishing (owner) ------------------------------------------
  /**
   * The publish option Approve will apply. Order: explicit `publish` in the request, the post's
   * stored option, then the stored time (set -> schedule). With none of those the owner must
   * choose: nothing is ever published by default.
   * @returns {{ mode: 'now'|'schedule'|'hold', at: string|null }}
   */
  function resolvePublish(p, opts = {}) {
    const mode = opts.publish ?? p.publish_mode ?? (p.scheduled_at ? "schedule" : null);
    if (!mode)
      throw new HttpError(
        400,
        "publish_option_required",
        'Choose when to publish before approving: { "publish": "now" } or { "publish": "schedule", "at": "<ISO time>" }.',
      );
    if (!["now", "schedule", "hold"].includes(mode))
      throw badRequest('publish must be "now", "schedule" or "hold".');
    if (mode !== "schedule") return { mode, at: null };
    const raw = opts.at ?? p.scheduled_at;
    const when = raw ? new Date(raw) : null;
    if (!when || Number.isNaN(when.getTime()))
      throw badRequest("Pick a date and time to schedule, or publish immediately instead.");
    if (when.getTime() < now().getTime() + 60_000)
      throw new HttpError(
        400,
        "schedule_time_passed",
        `The scheduled time (${when.toISOString()}) has passed or is less than a minute away. Pick a new time or switch to publish immediately.`,
      );
    return { mode, at: when.toISOString() };
  }

  /**
   * Approve a post and apply its publish option in one owner action:
   *   now      -> approve + publish immediately
   *   schedule -> approve + schedule for `at` (Meta native scheduling where it qualifies)
   *   hold     -> approve only (API/scripts; the app's UI always publishes or schedules)
   * Everything is validated before the approval is recorded, so a bad time approves nothing.
   * An already-approved (held) post can be approved again to apply an option.
   */
  async function approve(id, principal, opts = {}) {
    const p = getPost(id);
    if (!APPROVABLE.has(p.status) && p.status !== "approved")
      throw conflict(`Post ${id} is ${p.status}; only drafts can be approved.`);
    if (p.variants.length === 0) throw badRequest("Pick at least one account before approving.");
    const invalid = p.variants.filter((v) => v.validation.length);
    if (invalid.length)
      throw badRequest(
        `Fix validation errors first: ${invalid.map((v) => `${v.platform}: ${v.validation.join(" ")}`).join(" | ")}`,
      );
    const { mode, at } = resolvePublish(p, opts);
    if (p.status !== "approved")
      db.prepare(
        "INSERT INTO approvals (subject_type, subject_id, requested_by, decision, decided_at) VALUES ('post', ?, ?, 'approved', ?)",
      ).run(id, p.origin, iso(now()));
    // Attribution: the approver is responsible for the post (Approve applies publish now /
    // schedule). Re-approving a held post to apply an option makes that approver responsible.
    const w = actorOf(principal);
    db.prepare(
      "UPDATE posts SET status = 'approved', publish_mode = ?, scheduled_at = COALESCE(?, scheduled_at), updated_at = ?, approved_by_user_id = ?, approved_by_actor = ?, approved_via = ?, approved_at = ?, attribution_source = 'live' WHERE id = ?",
    ).run(
      mode === "hold" ? p.publish_mode : mode,
      at,
      iso(now()),
      w.userId,
      principal.actor,
      w.via,
      iso(now()),
      id,
    );
    audit({
      actor: principal.actor,
      action: "post.approve",
      resource: `post:${id}`,
      detail: { publish: mode, at },
    });
    if (mode === "schedule") {
      const r = await schedule(id, at, principal);
      return { ...r.post, action: "scheduled", results: r.results };
    }
    if (mode === "now") {
      const r = await publishNow(id, principal);
      return { ...r.post, action: "published", results: r.results };
    }
    return { ...getPost(id), action: "approved", results: [] };
  }

  function hasApproval(id) {
    const a = db
      .prepare(
        "SELECT decision FROM approvals WHERE subject_type = 'post' AND subject_id = ? ORDER BY id DESC",
      )
      .get(id);
    return a?.decision === "approved";
  }

  /** Live (queued or running) publish job for this variant of this post, if any. */
  function liveJobOf(postId, variantId) {
    return db
      .prepare(
        "SELECT id, state, run_at FROM jobs WHERE type = 'publish' AND state IN ('queued','running') AND json_extract(payload, '$.postId') = ? AND json_extract(payload, '$.variantId') = ? ORDER BY id LIMIT 1",
      )
      .get(postId, variantId);
  }

  /**
   * Targets of a post that would never publish: not published, not natively scheduled, and with
   * no live publish job. Read-only.
   */
  function unscheduledTargets(postId) {
    const rows = db
      .prepare(
        "SELECT v.id, v.status, a.platform, a.handle FROM post_variants v JOIN social_accounts a ON a.id = v.account_id WHERE v.post_id = ? ORDER BY v.id",
      )
      .all(postId);
    const out = [];
    for (const v of rows) {
      if (v.status === "published" || v.status === "inbox") continue;
      if (v.status === "scheduled_remote") {
        const pub = db
          .prepare("SELECT 1 FROM publications WHERE variant_id = ? AND scheduled_remote = 1")
          .get(v.id);
        if (pub) continue;
      }
      if (liveJobOf(postId, v.id)) continue;
      out.push({ variantId: v.id, platform: v.platform, account: v.handle, status: v.status });
    }
    return out;
  }

  /**
   * Safety net (read-only): scheduled posts with at least one target that has no live job and no
   * native schedule. Such a post would sit in Scheduled forever. Never changes data.
   */
  function strandedScheduled() {
    return db
      .prepare(
        "SELECT id, scheduled_at, workspace_id FROM posts WHERE status = 'scheduled' ORDER BY scheduled_at, id",
      )
      .all()
      .map((p) => ({
        postId: p.id,
        scheduledAt: p.scheduled_at,
        workspaceId: p.workspace_id,
        targets: unscheduledTargets(p.id),
      }))
      .filter((p) => p.targets.length);
  }

  /**
   * Undo what a failed schedule() call created: its queued jobs, and (best effort) the native
   * schedules it made. Targets that failed keep status "failed" and their error.
   */
  async function undoSchedule(postId, localJobIds, natives) {
    const t = iso(now());
    const cancelJob = db.prepare(
      `UPDATE jobs SET ${CANCEL_JOB_SET}, updated_at = ? WHERE id = ? AND state = 'queued'`,
    );
    for (const jobId of localJobIds) cancelJob.run(t, jobId);
    db.prepare(
      "UPDATE post_variants SET status = 'pending' WHERE post_id = ? AND status = 'queued'",
    ).run(postId);
    const out = [];
    for (const n of natives) {
      try {
        await getProvider(n.v.platform).cancelRemote(
          connections.accountContext(n.v.accountId),
          n.externalId,
        );
        db.prepare("DELETE FROM publications WHERE id = ?").run(n.publicationId);
        cancelJob.run(t, n.confirmJobId);
        db.prepare("UPDATE post_variants SET status = 'pending' WHERE id = ?").run(n.v.id);
        out.push({ variantId: n.v.id, platform: n.v.platform, ok: true });
      } catch (err) {
        out.push({ variantId: n.v.id, platform: n.v.platform, ok: false, error: err.message });
      }
    }
    return out;
  }

  /**
   * Schedule an approved post. Facebook and YouTube (public only) variants that qualify use
   * native scheduling (they publish even if this computer is off). YouTube unlisted/private
   * scheduled posts, and every other platform, use the local runner.
   */
  async function schedule(id, at, principal) {
    const p = getPost(id);
    if (p.status !== "approved")
      throw conflict(`Approve post ${id} before scheduling (it is ${p.status}).`);
    const when = new Date(at ?? p.scheduled_at);
    if (Number.isNaN(when.getTime())) throw badRequest("A valid schedule time is required.");
    if (when.getTime() < now().getTime() + 60_000)
      throw badRequest(
        "Schedule time must be at least 1 minute in the future (use Publish now instead).",
      );
    const results = [];
    /** What this call created, so a failed schedule can be undone (no half-scheduled post). */
    const madeLocal = [];
    const madeNative = [];
    for (const v of p.variants) {
      // Already published targets are never re-queued (and keep their status).
      if (v.status === "published" || v.status === "inbox") {
        results.push({ variantId: v.id, mode: "skipped", reason: "already published" });
        continue;
      }
      const adapter = getProvider(v.platform);
      const variant = withOptions(
        { text: v.text, link: v.options.link, media: resolveMedia(v.media) },
        v.options,
      );
      if (
        v.options.nativeSchedule !== false &&
        adapter.canNativeSchedule?.(variant, when, now(), {
          publicMedia: publicMedia ? publicMedia.available() : false,
        })
      ) {
        const ac = connections.accountContext(v.accountId);
        let nativeLinks = [];
        try {
          // Facebook fetches a stored video by file_url: mint its public link now. Meta downloads
          // it on its side after the call, so the link lives on for the grace period.
          if (adapter.publicVideoLinks && publicMedia) {
            const prepared = publicMedia.prepareFacebook(variant.media, { variantId: v.id });
            variant.media = prepared.media;
            nativeLinks = prepared.linkIds;
          }
          const out = await adapter.publish(ac, variant, {
            scheduleAt: when,
            now: now(),
            sleep,
            thumbnailPath: variant.thumbnailPath,
          });
          const pub = db
            .prepare(
              "INSERT INTO publications (variant_id, external_post_id, url, published_at, scheduled_remote) VALUES (?, ?, ?, NULL, 1)",
            )
            .run(v.id, out.externalId, out.url ?? null);
          db.prepare(
            "UPDATE post_variants SET status = 'scheduled_remote', last_error = NULL WHERE id = ?",
          ).run(v.id);
          const confirm = scheduleJob(db, {
            type: "confirm_remote",
            payload: { postId: id, variantId: v.id },
            runAt: new Date(when.getTime() + 5 * 60_000),
            idempotencyKey: `confirm:${v.id}:${when.toISOString()}`,
          });
          madeNative.push({
            v,
            externalId: out.externalId,
            publicationId: Number(pub.lastInsertRowid),
            confirmJobId: confirm.id,
          });
          results.push({ variantId: v.id, mode: "native", externalId: out.externalId });
        } catch (err) {
          const why = err.responseBody
            ? err.message + ": " + err.responseBody
            : String(err.message);
          db.prepare("UPDATE post_variants SET status = 'failed', last_error = ? WHERE id = ?").run(
            why.slice(0, 1000),
            v.id,
          );
          results.push({ variantId: v.id, mode: "native", error: err.message, kind: err.kind });
        } finally {
          publicMedia?.revoke(nativeLinks, {
            graceMs: publicMedia.settings().graceMinutes * 60_000,
            reason: "native_scheduled",
          });
        }
      } else {
        // scheduleJob revives a cancelled / missed / failed job with the same key instead of
        // returning it as if it were live (the Nov 26 post 155 bug), and never duplicates one.
        const job = scheduleJob(db, {
          type: "publish",
          payload: { postId: id, variantId: v.id, platform: v.platform },
          runAt: when,
          idempotencyKey: `publish:${v.id}:${when.toISOString()}`,
          maxAttempts: 4,
        });
        if (job.action !== "existing") madeLocal.push(job.id);
        db.prepare(
          "UPDATE post_variants SET status = 'queued', last_error = NULL WHERE id = ?",
        ).run(v.id);
        results.push({ variantId: v.id, mode: "local", jobId: job.id, job: job.action });
      }
    }
    // Invariant: a post is only "scheduled" when every target has a live publish job or a
    // native schedule (or is already published).
    const missing = unscheduledTargets(id);
    if (missing.length) {
      const undo = await undoSchedule(id, madeLocal, madeNative);
      const still = undo.filter((u) => !u.ok);
      const why = missing
        .map((m) => {
          const r = results.find((x) => x.variantId === m.variantId);
          return `${m.platform}${m.account ? ` @${m.account}` : ""}: ${r?.error ?? "no publish job could be queued"}`;
        })
        .join("; ");
      audit({
        actor: principal.actor,
        action: "post.schedule_failed",
        resource: `post:${id}`,
        detail: { at: when.toISOString(), missing, results, undo },
      });
      throw conflict(
        `Couldn't schedule post ${id} for every account (${why}). Nothing was scheduled${
          still.length
            ? `, except ${still.map((u) => `${u.platform} (still scheduled on the platform: cancel it there)`).join(", ")}`
            : ""
        }. Fix the problem and approve again.`,
        { code: "schedule_incomplete", missing, results },
      );
    }
    db.prepare(
      "UPDATE posts SET status = 'scheduled', scheduled_at = ?, updated_at = ? WHERE id = ?",
    ).run(when.toISOString(), iso(now()), id);
    markPublisher(id, principal, "schedule");
    audit({
      actor: principal.actor,
      action: "post.schedule",
      resource: `post:${id}`,
      detail: { at: when.toISOString(), results },
    });
    return { post: getPost(id), results };
  }

  async function publishNow(id, principal) {
    const p = getPost(id);
    if (p.status !== "approved")
      throw conflict(`Approve post ${id} before publishing (it is ${p.status}).`);
    db.prepare("UPDATE posts SET status = 'publishing', updated_at = ? WHERE id = ?").run(
      iso(now()),
      id,
    );
    markPublisher(id, principal, "now");
    audit({ actor: principal.actor, action: "post.publish_now", resource: `post:${id}` });
    const results = [];
    for (const v of p.variants) {
      try {
        results.push({ variantId: v.id, ...(await publishVariant(v.id, { manual: true })) });
      } catch (err) {
        results.push({ variantId: v.id, error: err.message, kind: err.kind });
      }
    }
    finalize(id);
    return { post: getPost(id), results };
  }

  /** Publish one variant. Used by publishNow and by the `publish` job at the scheduled time. */
  async function publishVariant(variantId, { manual = false } = {}) {
    const v = db.prepare("SELECT * FROM post_variants WHERE id = ?").get(variantId);
    if (!v) throw Object.assign(new Error(`Variant ${variantId} not found`), { permanent: true });
    const post = db.prepare("SELECT * FROM posts WHERE id = ?").get(v.post_id);
    if (!["scheduled", "publishing"].includes(post.status) || !hasApproval(post.id)) {
      throw Object.assign(
        new HttpError(
          409,
          "not_approved",
          `Post ${post.id} is not approved for publishing (status ${post.status}).`,
        ),
        { permanent: true },
      );
    }
    if (v.status === "published") return { skipped: "already published" };
    // Never publish a variant twice: a publication record that is not a pending native schedule
    // means it is already live, whatever the variant's status says.
    const live = db
      .prepare(
        "SELECT url, external_post_id FROM publications WHERE variant_id = ? AND (scheduled_remote = 0 OR published_at IS NOT NULL) ORDER BY id DESC",
      )
      .get(v.id);
    if (live)
      throw Object.assign(
        new HttpError(
          409,
          "already_published",
          `Variant ${v.id} was already published (${live.url ?? live.external_post_id ?? "see its publication"}); it will not be published again.`,
        ),
        { permanent: true, kind: "invalid" },
      );
    const ac = connections.accountContext(v.account_id);
    const adapter = getProvider(ac.account.platform);
    const options = JSON.parse(v.options);
    const variant = withOptions(
      { text: v.text, link: options.link, media: resolveMedia(JSON.parse(v.media)) },
      options,
    );
    const gone = variant.media.filter(
      (m) => m.missing || (m.path && !m.url && !fileExists(m.path)),
    );
    if (gone.length) {
      const msg = `Media missing on this PC: ${gone.map((m) => m.name ?? baseName(m.path ?? m.mediaId)).join(", ")}. Edit the post and upload the file again.`;
      db.prepare("UPDATE post_variants SET status = 'failed', last_error = ? WHERE id = ?").run(
        msg,
        v.id,
      );
      throw Object.assign(new HttpError(400, "media_missing", msg), {
        permanent: true,
        kind: "invalid",
      });
    }
    db.prepare("UPDATE post_variants SET status = 'publishing' WHERE id = ?").run(v.id);
    if (!manual)
      db.prepare("UPDATE posts SET status = 'publishing', updated_at = ? WHERE id = ?").run(
        iso(now()),
        post.id,
      );
    // Public media links are minted HERE, at the moment of publishing (each attempt, including
    // retries and rescheduled or delayed jobs, gets fresh links that live for the configured TTL
    // from now), never when the post is drafted, approved or scheduled.
    let linkIds = [];
    let published = false;
    let keepLinks = false;
    try {
      if (adapter.publicMediaLinks && publicMedia) {
        const prepared = publicMedia.prepareInstagram(variant.media, {
          variantId: v.id,
          connector: ac.connector?.id ?? ac.account.connector,
          loginForBusiness: Boolean(ac.app?.extra?.configId),
        });
        variant.media = prepared.media;
        linkIds = prepared.linkIds;
      } else if (adapter.publicVideoLinks && publicMedia) {
        // Facebook video: a public link when publicly hosted (file_url), else a chunked upload.
        const prepared = publicMedia.prepareFacebook(variant.media, { variantId: v.id });
        variant.media = prepared.media;
        linkIds = prepared.linkIds;
      } else if (adapter.needsPublicVideoLink?.(ac) && publicMedia) {
        // TikTok Accounts API: TikTok downloads the video from video_url (recommended TTL 30+ min).
        const prepared = publicMedia.prepareTikTok(variant.media, { variantId: v.id });
        variant.media = prepared.media;
        linkIds = prepared.linkIds;
      }
      let out;
      try {
        out = await adapter.publish(ac, variant, {
          sleep,
          thumbnailPath: variant.thumbnailPath,
        });
      } catch (err) {
        // Instagram rejected the resumable upload (4xx): publish again once, this time letting
        // Instagram download the video from a temporary public link.
        if (err?.fallback !== "public_link" || !publicMedia?.available()) throw err;
        audit({
          actor: "system",
          action: "post.publish_fallback_link",
          resource: `post:${post.id}`,
          detail: { variantId: v.id, reason: err.message, responseBody: err.responseBody ?? null },
        });
        const retry = publicMedia.prepareInstagram(variant.media, {
          variantId: v.id,
          connector: ac.connector?.id ?? ac.account.connector,
          forceLink: true,
        });
        variant.media = retry.media;
        linkIds.push(...retry.linkIds);
        out = await adapter.publish(ac, variant, {
          sleep,
          thumbnailPath: variant.thumbnailPath,
        });
      }
      db.prepare(
        "INSERT INTO publications (variant_id, external_post_id, url, published_at, scheduled_remote) VALUES (?, ?, ?, ?, 0)",
      ).run(v.id, out.externalId, out.url ?? null, iso(now()));
      const publishedStatus = out.status === "inbox" ? "inbox" : "published";
      keepLinks = Boolean(out.keepPublicLinks);
      if (out.followUp?.publishId)
        // TikTok Accounts API: still downloading or no public post id yet; check again later.
        scheduleJob(db, {
          type: "tiktok_publish_status",
          payload: {
            postId: post.id,
            variantId: v.id,
            publishId: out.followUp.publishId,
            attempt: 1,
          },
          runAt: new Date(now().getTime() + TT_FOLLOW_UP_MS),
          idempotencyKey: `tt-status:${v.id}:${out.followUp.publishId}:1`,
        });
      db.prepare("UPDATE post_variants SET status = ?, last_error = NULL WHERE id = ?").run(
        publishedStatus,
        v.id,
      );
      audit({
        actor: "system",
        action: "post.published",
        resource: `post:${post.id}`,
        detail: {
          variantId: v.id,
          platform: ac.account.platform,
          externalId: out.externalId,
          url: out.url,
          ...(out.publishId ? { publishId: out.publishId } : {}),
          ...(out.mode ? { mode: out.mode } : {}),
          ...(out.tiktokStatus ? { platformStatus: out.tiktokStatus } : {}),
          ...(out.note ? { note: out.note } : {}),
        },
      });
      published = true;
      if (!manual) finalize(post.id);
      return { externalId: out.externalId, url: out.url };
    } catch (err) {
      const permanent = ["invalid", "permission", "spend_cap", "quota", "auth"].includes(err.kind);
      // Keep the platform's own explanation (trimmed, token-free) next to our summary.
      const why = err.responseBody ? `${err.message}: ${err.responseBody}` : String(err.message);
      db.prepare("UPDATE post_variants SET status = ?, last_error = ? WHERE id = ?").run(
        permanent || manual ? "failed" : "queued",
        why.slice(0, 1000),
        v.id,
      );
      if (err.kind === "auth") connections.markError(v.account_id, err);
      audit({
        actor: "system",
        action: "post.publish_failed",
        resource: `post:${post.id}`,
        detail: {
          variantId: v.id,
          kind: err.kind ?? null,
          message: err.message,
          status: err.status ?? null,
          responseBody: err.responseBody ?? null,
        },
      });
      if (!manual && permanent) finalize(post.id);
      err.permanent = permanent;
      throw err;
    } finally {
      // Published: the platform has the files, so the links die now. Failed: keep them a short
      // grace period (the platform may still be downloading); a retry mints new ones.
      // TikTok Accounts API still downloading: the link lives until its own expiry.
      if (linkIds.length && !keepLinks)
        publicMedia.revoke(
          linkIds,
          published && !adapter.publicVideoLinks
            ? { reason: "published" }
            : {
                graceMs: publicMedia.settings().graceMinutes * 60_000,
                reason: published ? "published" : "publish_failed",
              },
        );
    }
  }

  /**
   * TikTok Accounts API follow-up: check a publish TikTok was still processing (or that had no
   * public post id yet). Complete: store the post id and permalink. Failed: mark the variant
   * failed with a plain reason. Still processing: check again, up to TT_FOLLOW_UP_MAX times
   * (TikTok says about 30 minutes is enough to download a 1 GB file).
   */
  async function checkTikTokPublish({ postId, variantId, publishId, attempt = 1 }) {
    const v = db.prepare("SELECT * FROM post_variants WHERE id = ?").get(variantId);
    if (!v) return { skipped: "variant gone" };
    const adapter = getProvider("tiktok");
    const ac = connections.accountContext(v.account_id);
    const st = await adapter.publishStatus(ac, publishId);
    const pub = db
      .prepare("SELECT * FROM publications WHERE variant_id = ? ORDER BY id DESC")
      .get(variantId);
    if (st.status === "FAILED") {
      const why = tiktokBusinessPublish.plainBusinessReason(st.reason ?? "internal");
      db.prepare("UPDATE post_variants SET status = 'failed', last_error = ? WHERE id = ?").run(
        why,
        variantId,
      );
      audit({
        actor: "system",
        action: "post.publish_failed",
        resource: `post:${postId}`,
        detail: { variantId, publishId, reason: st.reason, platform: "tiktok", mode: "business" },
      });
      finalize(postId);
      return { status: st.status, reason: st.reason };
    }
    const postIdOnTikTok = st.postIds[0] ?? null;
    if (st.status === "PUBLISH_COMPLETE" && postIdOnTikTok) {
      const url = tiktokBusinessPublish.permalinkOf(ac.account?.handle, postIdOnTikTok);
      if (pub)
        db.prepare("UPDATE publications SET external_post_id = ?, url = ? WHERE id = ?").run(
          postIdOnTikTok,
          url,
          pub.id,
        );
      audit({
        actor: "system",
        action: "post.publish_confirmed",
        resource: `post:${postId}`,
        detail: { variantId, publishId, postId: postIdOnTikTok, url, platform: "tiktok" },
      });
      return { status: st.status, postId: postIdOnTikTok, url };
    }
    if (attempt < TT_FOLLOW_UP_MAX)
      scheduleJob(db, {
        type: "tiktok_publish_status",
        payload: { postId, variantId, publishId, attempt: attempt + 1 },
        runAt: new Date(now().getTime() + TT_FOLLOW_UP_MS),
        idempotencyKey: `tt-status:${variantId}:${publishId}:${attempt + 1}`,
      });
    return { status: st.status, again: attempt < TT_FOLLOW_UP_MAX };
  }

  /** Mark a natively scheduled FB variant as published after its time passed. */
  function confirmRemote(variantId) {
    db.prepare(
      "UPDATE post_variants SET status = 'published' WHERE id = ? AND status = 'scheduled_remote'",
    ).run(variantId);
    db.prepare(
      "UPDATE publications SET published_at = COALESCE(published_at, ?) WHERE variant_id = ?",
    ).run(iso(now()), variantId);
    const v = db.prepare("SELECT post_id FROM post_variants WHERE id = ?").get(variantId);
    if (v) finalize(v.post_id);
  }

  function finalize(postId) {
    const vs = db
      .prepare("SELECT status FROM post_variants WHERE post_id = ?")
      .all(postId)
      .map((r) => r.status);
    if (vs.some((s) => ["queued", "publishing", "scheduled_remote", "pending"].includes(s))) return;
    // Variant status may be "inbox" (TikTok draft uploaded; finish in the app). The posts.status
    // CHECK constraint has no "inbox" value, so the post is marked published once every variant
    // has left the local queue. The board reads variant status for the TikTok inbox note.
    let status = "failed";
    if (vs.length && vs.every((s) => s === "published" || s === "inbox")) status = "published";
    db.prepare("UPDATE posts SET status = ?, updated_at = ? WHERE id = ?").run(
      status,
      iso(now()),
      postId,
    );
  }

  async function cancel(id, principal) {
    const p = getPost(id);
    if (!["scheduled", "approved", "pending", "draft", "suggested", "missed"].includes(p.status))
      throw conflict(`Post ${id} is ${p.status} and cannot be cancelled.`);
    db.prepare(
      `UPDATE jobs SET ${CANCEL_JOB_SET}, updated_at = ? WHERE state IN ('queued','missed') AND json_extract(payload, '$.postId') = ?`,
    ).run(iso(now()), id);
    const remote = [];
    for (const v of p.variants.filter(
      (x) => x.status === "scheduled_remote" && x.publication?.external_post_id,
    )) {
      const adapter = getProvider(v.platform);
      try {
        await adapter.cancelRemote(
          connections.accountContext(v.accountId),
          v.publication.external_post_id,
        );
        db.prepare("UPDATE post_variants SET status = 'cancelled' WHERE id = ?").run(v.id);
        remote.push({ variantId: v.id, ok: true });
      } catch (err) {
        remote.push({ variantId: v.id, ok: false, error: err.message });
      }
    }
    db.prepare(
      "UPDATE post_variants SET status = 'cancelled' WHERE post_id = ? AND status IN ('queued','pending')",
    ).run(id);
    db.prepare("UPDATE posts SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      iso(now()),
      id,
    );
    audit({
      actor: principal.actor,
      action: "post.cancel",
      resource: `post:${id}`,
      detail: { remote },
    });
    return { post: getPost(id), remote };
  }

  function remove(id, principal) {
    const p = getPost(id);
    if (["scheduled", "publishing", "published"].includes(p.status))
      throw conflict(
        p.status === "published"
          ? `Post ${id} is published; delete it on the platform instead.`
          : `Post ${id} is ${p.status}; cancel it first.`,
      );
    db.prepare(
      `UPDATE jobs SET ${CANCEL_JOB_SET}, updated_at = ? WHERE state IN ('queued','missed') AND json_extract(payload, '$.postId') = ?`,
    ).run(iso(now()), id);
    db.prepare("DELETE FROM approvals WHERE subject_type = 'post' AND subject_id = ?").run(id);
    db.prepare("DELETE FROM posts WHERE id = ?").run(id);
    audit({ actor: principal.actor, action: "post.delete", resource: `post:${id}` });
    return { ok: true, id };
  }

  return {
    remove,
    getPost,
    strandedScheduled,
    unscheduledTargets,
    setCampaigns,
    campaignsOf,
    listPosts,
    createDraft,
    updateDraft,
    approve,
    schedule,
    publishNow,
    publishVariant,
    confirmRemote,
    checkTikTokPublish,
    cancel,
  };
}
