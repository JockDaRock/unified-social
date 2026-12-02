import { CANCEL_JOB_SET } from "@unified-social/jobs";
import { badRequest, conflict, notFound } from "./http-errors.js";

/**
 * Moving and duplicating accounts between workspaces (owner only; see docs/DEVELOPMENT.md
 * "Moving and sharing accounts").
 *
 * - One platform account is always one social_accounts row. Its home workspace is
 *   social_accounts.workspace_id; "Duplicate to workspace…" adds an account_workspaces link, so
 *   both workspaces use the same row: one set of tokens (an X refresh-token rotation or a
 *   reconnect applies to both), one sync (paid X reads happen once) and one shared inbox and
 *   analytics history.
 * - "Move to workspace…" re-points the membership (home or link) from the source workspace to the
 *   target. Everything keyed by the account (inbox, analytics snapshots, sync cursors, budgets,
 *   settings) goes with it. Unpublished posts in the source that target the account lose that
 *   target; published posts and their publications stay in the source.
 * - Removing a shared account from one workspace removes only that membership; tokens are never
 *   revoked or deleted while another workspace still uses the account.
 */

// A target in one of these states is mid-flight at the platform; it can't be dropped safely.
const IN_FLIGHT = new Set(["publishing", "scheduled_remote"]);
// Post states that fall back to draft when their last target is dropped.
const BACK_TO_DRAFT = new Set(["approved", "scheduled", "failed", "missed"]);

const PLATFORM_NAMES = {
  facebook: "Facebook",
  instagram: "Instagram",
  x: "X",
  linkedin: "LinkedIn",
};

export function createAccountTransferService({ db, connections, audit, now = () => new Date() }) {
  const iso = (d) => d.toISOString();

  function workspaceRow(id) {
    const w = db.prepare("SELECT id, name FROM workspaces WHERE id = ?").get(Number(id));
    if (!w) throw notFound(`Workspace ${id} not found`);
    return w;
  }

  function memberAccount(accountId, workspaceId) {
    if (!connections.isMember(accountId, workspaceId))
      throw notFound(`Account ${accountId} not found in this workspace`);
    return connections.getAccountRow(accountId);
  }

  const baseId = (externalId) => String(externalId).replace(/:archived:\d+$/, "");

  /** Unpublished targets of the account in posts of one workspace. */
  function pendingTargets(accountId, workspaceId) {
    return db
      .prepare(
        `SELECT v.id AS variantId, v.status AS variantStatus, p.id AS postId, p.status AS postStatus,
                substr(p.content, 1, 80) AS content
         FROM post_variants v JOIN posts p ON p.id = v.post_id
         WHERE v.account_id = ? AND p.workspace_id = ?
           AND p.status NOT IN ('published','cancelled') AND v.status != 'published'
           AND NOT EXISTS (SELECT 1 FROM publications pub WHERE pub.variant_id = v.id AND pub.published_at IS NOT NULL)
         ORDER BY p.id`,
      )
      .all(Number(accountId), Number(workspaceId));
  }

  /** Another live account in `workspaceId` that is the same platform account. */
  function sameAccountIn(acc, workspaceId) {
    return (
      db
        .prepare(
          `SELECT a.* FROM social_accounts a
           WHERE a.id != ? AND a.platform = ? AND a.status != 'disconnected'
             AND a.id IN (SELECT account_id FROM account_members WHERE workspace_id = ?)`,
        )
        .all(acc.id, acc.platform, Number(workspaceId))
        .find(
          (o) =>
            baseId(o.external_id) === baseId(acc.external_id) ||
            (acc.handle && o.handle && o.handle.toLowerCase() === acc.handle.toLowerCase()),
        ) ?? null
    );
  }

  function costNote(acc) {
    if (acc.platform === "x")
      return (
        "No extra X API cost: both workspaces use one shared connection, so the account is synced once " +
        "(one set of pay-per-use reads) and its inbox and analytics show in both. Posts you publish from " +
        "either workspace are billed per post as usual."
      );
    return "Both workspaces use one shared connection; the account is synced once and its inbox and analytics show in both.";
  }

  /**
   * What a move / duplicate / remove would do, and why it can't happen (`blockers`).
   * @param {"move"|"duplicate"|"remove"} mode
   */
  function preview(accountId, fromWs, toWs, mode) {
    if (!["move", "duplicate", "remove"].includes(mode)) throw badRequest(`Unknown mode ${mode}`);
    const acc = memberAccount(accountId, fromWs);
    const from = workspaceRow(fromWs);
    const to = mode === "remove" ? null : workspaceRow(toWs);
    const name = acc.display_name ?? acc.handle ?? baseId(acc.external_id);
    const blockers = [];
    if (to && to.id === from.id)
      blockers.push({ code: "same_workspace", message: `${name} is already in “${from.name}”.` });
    if (to && acc.status === "disconnected")
      blockers.push({
        code: "disconnected",
        message: `${name} is disconnected. Reconnect it before moving or duplicating it.`,
      });
    if (to && to.id !== from.id) {
      if (connections.isMember(acc.id, to.id))
        blockers.push({
          code: "already_in_target",
          message: `${name} is already in “${to.name}”.`,
        });
      else {
        const twin = sameAccountIn(acc, to.id);
        if (twin)
          blockers.push({
            code: "same_account_in_target",
            message: `“${to.name}” already has this ${PLATFORM_NAMES[acc.platform] ?? acc.platform} account (account ${twin.id}). Remove it there first.`,
            accountId: twin.id,
          });
      }
    }
    const members = connections.memberships(acc.id);
    // Unpublished posts in the source lose this target on move, and on remove when the account
    // stays connected elsewhere (an unshared disconnect keeps the old soft-delete behaviour).
    const drops =
      mode === "move" || (mode === "remove" && members.length > 1)
        ? pendingTargets(acc.id, from.id)
        : [];
    const inFlight = drops.filter(
      (t) => IN_FLIGHT.has(t.variantStatus) || t.postStatus === "publishing",
    );
    if (inFlight.length)
      blockers.push({
        code: "in_flight",
        message:
          `Post${inFlight.length > 1 ? "s" : ""} ${[...new Set(inFlight.map((t) => `#${t.postId}`))].join(", ")} ` +
          `${inFlight.length > 1 ? "are" : "is"} publishing or scheduled on the platform for ${name}. ` +
          "Cancel it on the Calendar (or wait until it publishes), then try again.",
        postIds: [...new Set(inFlight.map((t) => t.postId))],
      });
    const postIds = [...new Set(drops.map((t) => t.postId))];
    return {
      mode,
      account: {
        id: acc.id,
        platform: acc.platform,
        handle: acc.handle,
        displayName: acc.display_name,
        homeWorkspaceId: acc.workspace_id,
      },
      from,
      to,
      memberships: members,
      allowed: blockers.length === 0,
      blockers,
      unpublishedPosts: {
        count: postIds.length,
        posts: postIds.map((id) => {
          const t = drops.find((d) => d.postId === id);
          return { id, status: t.postStatus, content: t.content };
        }),
      },
      costNote: mode === "duplicate" ? costNote(acc) : null,
    };
  }

  function assertAllowed(p) {
    if (p.allowed) return;
    const b = p.blockers[0];
    if (b.code === "same_workspace") throw badRequest(b.message, { code: b.code });
    throw conflict(b.message, { code: b.code, blockers: p.blockers });
  }

  /** Drop unpublished targets: cancel their queued jobs, delete the variants, fix post status. */
  function dropTargets(targets) {
    const t = iso(now());
    for (const x of targets) {
      db.prepare(
        `UPDATE jobs SET ${CANCEL_JOB_SET}, updated_at = ? WHERE state IN ('queued','missed') AND json_extract(payload, '$.variantId') = ?`,
      ).run(t, x.variantId);
      db.prepare("DELETE FROM post_variants WHERE id = ?").run(x.variantId);
    }
    for (const postId of new Set(targets.map((x) => x.postId))) {
      const p = db.prepare("SELECT status FROM posts WHERE id = ?").get(postId);
      const left = db
        .prepare("SELECT status FROM post_variants WHERE post_id = ?")
        .all(postId)
        .map((r) => r.status);
      let status = p.status;
      if (!left.length && BACK_TO_DRAFT.has(p.status)) {
        status = "draft";
        db.prepare(
          `UPDATE jobs SET ${CANCEL_JOB_SET}, updated_at = ? WHERE state IN ('queued','missed') AND json_extract(payload, '$.postId') = ?`,
        ).run(t, postId);
      } else if (left.length && p.status === "failed" && left.every((s) => s === "published"))
        status = "published";
      db.prepare("UPDATE posts SET status = ?, updated_at = ? WHERE id = ?").run(status, t, postId);
    }
    return targets.length;
  }

  /** Make the oldest link the account's home and delete that link (tokens untouched). */
  function promote(accountId) {
    const link = db
      .prepare(
        "SELECT workspace_id FROM account_workspaces WHERE account_id = ? ORDER BY created_at, rowid LIMIT 1",
      )
      .get(accountId);
    if (!link) return null;
    db.prepare("UPDATE social_accounts SET workspace_id = ? WHERE id = ?").run(
      link.workspace_id,
      accountId,
    );
    db.prepare("DELETE FROM account_workspaces WHERE account_id = ? AND workspace_id = ?").run(
      accountId,
      link.workspace_id,
    );
    return link.workspace_id;
  }

  /** Move the account (and everything keyed by it) from `fromWs` to `toWs`. */
  function move(accountId, fromWs, toWs, principal) {
    const p = preview(accountId, fromWs, Number(toWs), "move");
    assertAllowed(p);
    const acc = connections.getAccountRow(accountId);
    let dropped = 0;
    db.transaction(() => {
      dropped = dropTargets(pendingTargets(acc.id, p.from.id));
      if (acc.workspace_id === p.from.id)
        db.prepare("UPDATE social_accounts SET workspace_id = ? WHERE id = ?").run(p.to.id, acc.id);
      else
        db.prepare(
          "UPDATE account_workspaces SET workspace_id = ?, created_at = ?, created_by = ? WHERE account_id = ? AND workspace_id = ?",
        ).run(p.to.id, iso(now()), principal?.actor ?? null, acc.id, p.from.id);
    })();
    const detail = {
      platform: acc.platform,
      from: p.from.id,
      to: p.to.id,
      droppedTargets: dropped,
      posts: p.unpublishedPosts.posts.map((x) => x.id),
    };
    for (const ws of [p.from.id, p.to.id])
      audit({
        actor: principal?.actor ?? "owner",
        action: "account.move",
        resource: `account:${acc.id}`,
        detail,
        workspaceId: ws,
      });
    return {
      ok: true,
      droppedTargets: dropped,
      postsUpdated: p.unpublishedPosts.count,
      account: connections.publicAccount(connections.getAccountRow(acc.id), p.to.id),
    };
  }

  /** Share the account with `toWs` too (one row, one credential). */
  function duplicate(accountId, fromWs, toWs, principal) {
    const p = preview(accountId, fromWs, Number(toWs), "duplicate");
    assertAllowed(p);
    db.prepare(
      "INSERT INTO account_workspaces (account_id, workspace_id, created_at, created_by) VALUES (?, ?, ?, ?)",
    ).run(p.account.id, p.to.id, iso(now()), principal?.actor ?? null);
    const detail = { platform: p.account.platform, from: p.from.id, to: p.to.id, shared: true };
    for (const ws of [p.from.id, p.to.id])
      audit({
        actor: principal?.actor ?? "owner",
        action: "account.duplicate",
        resource: `account:${p.account.id}`,
        detail,
        workspaceId: ws,
      });
    return {
      ok: true,
      costNote: p.costNote,
      account: connections.publicAccount(connections.getAccountRow(p.account.id), p.to.id),
    };
  }

  /**
   * Disconnect from one workspace. A shared account only leaves this workspace (its tokens stay
   * for the others); an unshared account is fully disconnected as before.
   */
  async function removeFromWorkspace(accountId, workspaceId, { revoke = true } = {}, principal) {
    const p = preview(accountId, workspaceId, null, "remove");
    if (p.memberships.length <= 1) return connections.disconnect(accountId, { revoke });
    assertAllowed(p);
    const acc = connections.getAccountRow(accountId);
    let dropped = 0;
    let newHome = null;
    db.transaction(() => {
      dropped = dropTargets(pendingTargets(acc.id, p.from.id));
      if (acc.workspace_id === p.from.id) newHome = promote(acc.id);
      else
        db.prepare("DELETE FROM account_workspaces WHERE account_id = ? AND workspace_id = ?").run(
          acc.id,
          p.from.id,
        );
    })();
    audit({
      actor: principal?.actor ?? "owner",
      action: "account.unshare",
      resource: `account:${acc.id}`,
      detail: { platform: acc.platform, workspace: p.from.id, newHome, droppedTargets: dropped },
      workspaceId: p.from.id,
    });
    return {
      ok: true,
      revoked: null,
      unshared: true,
      droppedTargets: dropped,
      stillIn: connections.memberships(acc.id),
    };
  }

  /**
   * Before a workspace is deleted: drop its links and hand shared accounts homed there to their
   * oldest other workspace, so deleting the workspace never touches tokens another one uses.
   * @returns {number[]} ids of accounts that were handed over
   */
  function releaseWorkspace(workspaceId) {
    const ws = Number(workspaceId);
    const handed = [];
    db.transaction(() => {
      db.prepare("DELETE FROM account_workspaces WHERE workspace_id = ?").run(ws);
      const homed = db
        .prepare(
          "SELECT DISTINCT a.id FROM social_accounts a JOIN account_workspaces l ON l.account_id = a.id WHERE a.workspace_id = ?",
        )
        .pluck()
        .all(ws);
      for (const id of homed) {
        // Posts of the deleted workspace go with it; drop their targets first so nothing queued
        // publishes on the account's behalf.
        dropTargets(pendingTargets(id, ws));
        promote(id);
        handed.push(id);
      }
    })();
    return handed;
  }

  return { preview, move, duplicate, removeFromWorkspace, releaseWorkspace };
}
