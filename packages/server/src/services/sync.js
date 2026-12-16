import { enqueue } from "@unified-social/jobs";
import { getProvider } from "@unified-social/providers";
import { BACKFILL } from "./analytics.js";
import { isTimeZone, latestDueSlot, normalizeTimes } from "../lib/zoned-slots.js";

/**
 * Queues periodic sync jobs for every connected account. Idempotency keys are per time slot, so
 * calling tick() often never double-queues. X and LinkedIn inbox syncs have their own (longer)
 * intervals: X reads are billed and LinkedIn limits calls per member per day.
 */
export function createSyncScheduler({ db, config, connections, now, discover, brightdata }) {
  /**
   * Analytics at fixed local times (config.sync.analyticsTimes, e.g. ["07:00","18:00"], in
   * config.sync.timeZone, else config.timezone). Null when not configured: then the old
   * analyticsHours slot is used.
   */
  function analyticsSchedule() {
    const times = normalizeTimes(config.sync?.analyticsTimes);
    if (!times.length) return null;
    const tz = [config.sync?.timeZone, config.timezone, "UTC"].find(isTimeZone);
    return { times, tz };
  }
  /** A sync_metrics job for this account already queued, running or done since `atMs`. */
  const syncedSince = (accountId, atMs) =>
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM jobs WHERE type = 'sync_metrics' AND state IN ('queued','running','done') AND json_extract(payload, '$.accountId') = ? AND run_at >= ? LIMIT 1",
        )
        .get(accountId, new Date(atMs).toISOString()),
    );
  const keyExists = (key) =>
    Boolean(db.prepare("SELECT 1 FROM jobs WHERE idempotency_key = ?").get(key));

  function tick() {
    const t = now().getTime();
    const queued = [];
    for (const a of connections.listAccounts({ workspaceId: "all" })) {
      if (a.status === "disconnected" || !getProvider(a.platform)?.implemented) continue;
      // Authorization is gone (e.g. Google invalid_grant): every sync would only fail and hit
      // the token endpoint again. Wait for the user to reconnect (which sets it back to connected).
      if (a.status === "needs_reauth") continue;
      // X reads are billed; LinkedIn's daily call limits are small (Development tier).
      const inboxMin =
        a.platform === "x"
          ? config.sync.xInboxMinutes
          : a.platform === "linkedin"
            ? (config.sync.linkedinInboxMinutes ?? 180)
            : config.sync.inboxMinutes;
      const at = analyticsSchedule();
      const slots = [
        ["sync_inbox", inboxMin * 60_000],
        ...(at ? [] : [["sync_metrics", config.sync.analyticsHours * 3600_000]]),
      ];
      if (at) {
        // Once per account per local time slot, key sync_metrics:<acct>:<localDate>T<HH:MM>.
        // Only the latest due slot is queued (no replay of every missed slot after downtime),
        // and not if this account already synced since that slot (e.g. the old 24 h UTC slot
        // that ran at the same moment, so switching over doesn't add an extra sync).
        const slot = latestDueSlot(t, at.times, at.tz);
        if (slot) {
          const key = `sync_metrics:${a.id}:${slot.label}`;
          if (keyExists(key) || !syncedSince(a.id, slot.at)) {
            const id = enqueue(db, {
              type: "sync_metrics",
              payload: { accountId: a.id },
              runAt: new Date(t),
              idempotencyKey: key,
              maxAttempts: 2,
            });
            queued.push({ type: "sync_metrics", accountId: a.id, jobId: id });
          }
        }
      }
      for (const [type, every] of slots) {
        const slot = Math.floor(t / every);
        const id = enqueue(db, {
          type,
          payload: { accountId: a.id },
          runAt: new Date(t),
          idempotencyKey: `${type}:${a.id}:${slot}`,
          maxAttempts: 2,
        });
        queued.push({ type, accountId: a.id, jobId: id });
      }
      // One-time analytics history backfill per account (free APIs only). The key never repeats,
      // so this queues once; the job then walks back in small, spaced steps on its own.
      if (BACKFILL[a.platform]) {
        const id = enqueue(db, {
          type: "backfill_metrics",
          payload: { accountId: a.id, run: "v1" },
          runAt: new Date(t),
          idempotencyKey: `backfill_metrics:v1:${a.id}:start`,
          maxAttempts: 3,
        });
        queued.push({ type: "backfill_metrics", accountId: a.id, jobId: id });
      }
    }
    // Long-lived token refresh (Instagram Login): one job per hour slot; the handler picks the
    // accounts that are due, so this is cheap when there is nothing to do.
    const hasRefreshing = connections
      .listAccounts({ workspaceId: "all" })
      .some((a) => a.autoRefresh && a.tokenExpiresAt && ["connected", "error"].includes(a.status));
    if (hasRefreshing) {
      const slot = Math.floor(t / 3600_000);
      const id = enqueue(db, {
        type: "refresh_tokens",
        payload: {},
        runAt: new Date(t),
        idempotencyKey: `refresh_tokens:${slot}`,
        maxAttempts: 1,
      });
      queued.push({ type: "refresh_tokens", jobId: id });
    }
    // Trends / Influencers: one job per hour slot; the handler refreshes only the topics whose
    // sources are due (trends.refreshHours for Instagram, trends.xRefreshHours for billed X).
    if (discover?.hasDueWork()) {
      const slot = Math.floor(t / 3600_000);
      const id = enqueue(db, {
        type: "refresh_trends",
        payload: {},
        runAt: new Date(t),
        idempotencyKey: `refresh_trends:${slot}`,
        maxAttempts: 1,
      });
      queued.push({ type: "refresh_trends", jobId: id });
    }
    brightdata?.resumeStale();
    return queued;
  }
  return { tick };
}

/** Job handlers wired to services (used by the CLI's job runner). */
export function createJobHandlers(svc) {
  return {
    noop: () => {},
    publish: async (payload) => svc.posts.publishVariant(payload.variantId),
    confirm_remote: async (payload) => svc.posts.confirmRemote(payload.variantId),
    tiktok_publish_status: async (payload) => svc.posts.checkTikTokPublish(payload),
    sync_inbox: async (payload) => svc.inbox.syncAccount(payload.accountId),
    sync_metrics: async (payload) =>
      svc.analytics.syncAccount(payload.accountId, { postDays: payload.postDays }),
    backfill_metrics: async (payload) =>
      svc.analytics.backfillStep(payload.accountId, { cursor: payload.cursor, run: payload.run }),
    refresh_tokens: async () => {
      await svc.connections.refreshDue();
    },
    refresh_trends: async () => {
      await svc.discover.refreshDue();
    },
    // Bright Data runs: one progress check per job; the handler queues the next check itself.
    brightdata_poll: async (payload) => svc.brightdata.poll(payload.runId),
  };
}
