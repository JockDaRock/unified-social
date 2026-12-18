import { getProvider } from "@unified-social/providers";
import { enqueue } from "@unified-social/jobs";
import { storeInboxItems } from "./inbox-store.js";

/**
 * Which stored metric names feed each dashboard figure, per platform.
 *  - `daily`: a per-day value (sums over a period are meaningful).
 *  - `lifetime`: a running lifetime total over the account's recent posts (X public_metrics,
 *    TikTok video.list). Never summed into period totals or deltas; the chart shows its
 *    day-over-day change instead, labelled as such.
 *  - `followers`: a point-in-time count stored once per day.
 */
export const METRIC_MAP = {
  facebook: {
    views: { daily: "page_media_view" },
    engagements: { daily: "page_post_engagements" },
    followers: "page_follows",
    impressionsAreViews: true,
    source: "Page insights",
  },
  instagram: {
    views: { daily: "views" },
    engagements: { daily: "total_interactions" },
    followers: "followers",
    impressionsAreViews: true,
    source: "Business account insights; followers_count from the IG user",
  },
  x: {
    views: { lifetime: ["recent_posts.impression_count"] },
    engagements: {
      lifetime: [
        "recent_posts.like_count",
        "recent_posts.retweet_count",
        "recent_posts.reply_count",
        "recent_posts.quote_count",
      ],
    },
    followers: "followers",
    source:
      "X API v2 public_metrics: lifetime totals over your 20 most recent posts; followers from users/me (once a day)",
  },
  // Pages: organizationalEntityShareStatistics (DAY); profiles: memberCreatorPostAnalytics (DAILY).
  linkedin: {
    views: { daily: "impressions" },
    engagements: { daily: "engagements" },
    followers: "followers",
    impressionsAreViews: true,
    source: "LinkedIn Page share statistics / member post analytics (Community Management API)",
  },
  // views / watch time / engagements from Analytics API; subscriberCount is a point-in-time
  // snapshot (not ad impressions — those are a separate Analytics metric and are not collected).
  youtube: {
    views: { daily: "views" },
    engagements: { daily: "engagements" },
    followers: "followers",
    watchMinutes: { daily: "watch_minutes" },
    source:
      "YouTube Analytics API (views, estimatedMinutesWatched, subscribers gained/lost, likes+comments+shares; data lags 2-3 days). Ad impressions are not collected.",
  },
  tiktok: {
    views: { daily: "business_views", lifetime: ["views"] },
    engagements: { daily: "business_engagements", lifetime: ["engagements"] },
    followers: "followers",
    watchMinutes: { daily: "watch_minutes" },
    source:
      "When the TikTok Accounts API is connected: official daily profile insights (/business/get/) and watch time from /business/video/list/. Otherwise Display API lifetime totals over your 20 most recent public videos (video.list) and followers from user/info.",
  },
};

/** A previous period must have daily data on at least this share of its days to be compared. */
export const MIN_COVERAGE = 0.8;

/**
 * One-time history backfill, per platform (free APIs only; X and TikTok have no history API).
 *  - days: how far back; chunkDays: the range of one API request; perJob: requests per job;
 *    gapMs: pause before the next job, so a backfill never hogs the job runner or a rate limit.
 * Days that already have the platform's daily views metric are skipped without a call.
 */
export const BACKFILL = {
  // Page insights: period=day, at most 93 days per since/until request.
  facebook: { days: 400, chunkDays: 90, perJob: 1, gapMs: 15_000 },
  // Account insights: total_value metrics are one total per request, so one day per request.
  instagram: { days: 62, chunkDays: 1, perJob: 2, gapMs: 30_000 },
  // Time-bound share/follower statistics: rolling 12 months.
  // minSpareCalls: only run while the local daily call budget has this many calls to spare
  // after the publishing reserve, so the backfill never starves syncs or scheduled posts.
  linkedin: { days: 360, chunkDays: 30, perJob: 1, gapMs: 60_000, minSpareCalls: 30 },
  // Analytics reports: full channel history, one request with dimensions=day.
  youtube: { days: 400, chunkDays: 400, perJob: 1, gapMs: 15_000 },
};

/**
 * Per-post insights read by adapters that need the publications' ids (Facebook, Instagram): the
 * account's posts published in the last `days`, newest first, at most `max` per sync.
 */
export const POST_METRICS = { days: 90, max: 60 };

/** Point-in-time metrics never written from a history backfill (their value is "now"). */
const POINT_IN_TIME = new Set(["followers", "media_count", "following", "tweet_count"]);

const DAY_MS = 86400_000;
const isoDay = (d) => new Date(d).toISOString().slice(0, 10);
const utcMidnight = (d) => {
  const x = new Date(d);
  return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
};
const asList = (m) => (m == null ? [] : Array.isArray(m) ? m : [m]);

/**
 * A post returned by an adapter's fetchMetrics (X) as an own inbox item: a "post", or an own
 * "reply" (threaded under its conversation) when it answers another post.
 */
function ownPostItem(ac, p) {
  const isReply = Boolean(p.replyTo);
  return {
    type: isReply ? "reply" : "post",
    externalId: p.externalId,
    parentExternalId: isReply ? p.replyTo : null,
    postExternalId: isReply ? (p.conversationId ?? p.replyTo) : p.externalId,
    author: ac.account.handle ?? null,
    authorId: ac.account.externalId ?? null,
    text: p.text ?? "",
    receivedAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
    permalink: p.url ?? null,
    isOwn: true,
    commentCount: p.metrics?.reply_count ?? null,
    likeCount: p.metrics?.like_count ?? null,
  };
}

/** Daily metric snapshots per account (and per published post where the platform reports it). */
export function createAnalyticsService({
  db,
  connections,
  audit,
  now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  const upsert = db.prepare(
    `INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(target_type, target_id, metric, date) DO UPDATE SET value = excluded.value`,
  );
  const hasRow = (accountId, metric, date) =>
    Boolean(
      db
        .prepare(
          "SELECT 1 FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND metric = ? AND date = ?",
        )
        .get(accountId, metric, date),
    );

  /**
   * Lifetime insights for the account's recently published posts, for adapters that read them per
   * publication (Meta, YouTube). An adapter may widen the window with
   * postMetricsWindow: { days, max } (null = no limit). Never throws: a failure is returned as a
   * note so the account-level metrics of the same sync are still stored.
   */
  async function readPostMetrics(ac, adapter, accountId, { postDays } = {}) {
    if (!adapter.fetchPostMetrics) return null;
    const t = now();
    const win = adapter.postMetricsWindow ?? {};
    const days =
      Number(postDays) > 0
        ? Number(postDays)
        : win.days === undefined
          ? POST_METRICS.days
          : win.days;
    const max = win.max === undefined ? POST_METRICS.max : (win.max ?? -1);
    const pubs = db
      .prepare(
        `SELECT p.id, p.external_post_id AS externalId FROM publications p JOIN post_variants v ON v.id = p.variant_id
          WHERE v.account_id = ? AND p.external_post_id IS NOT NULL AND p.published_at IS NOT NULL
            AND p.published_at >= ? AND p.published_at <= ?
          ORDER BY p.published_at DESC LIMIT ?`,
      )
      .all(
        accountId,
        days == null ? "" : new Date(t.getTime() - days * DAY_MS).toISOString(),
        t.toISOString(),
        max,
      );
    if (!pubs.length) return { pubs, snapshots: [], read: 0, failed: [] };
    try {
      const r = await adapter.fetchPostMetrics(
        ac,
        pubs.map((p) => ({ externalId: p.externalId })),
        { sleep, now: t },
      );
      return { pubs, snapshots: r.snapshots ?? [], read: r.read ?? 0, failed: r.failed ?? [] };
    } catch (err) {
      return { pubs, snapshots: [], read: 0, failed: [], error: err.message };
    }
  }

  async function syncAccount(accountId, { postDays } = {}) {
    const ac = connections.accountContext(accountId);
    // Don't call the provider (or its token endpoint) for an account that needs a reconnect.
    if (ac.account.status === "needs_reauth") return { accountId, skipped: "needs_reauth" };
    const adapter = getProvider(ac.account.platform);
    const t = now();
    const until = utcMidnight(t);
    const since = new Date(until.getTime() - DAY_MS);
    const today = isoDay(t);
    const opts = { since, until };
    if (ac.account.platform === "x") {
      // Both X reads are billed: at most once per account per UTC day.
      opts.posts = !hasRow(accountId, "recent_posts.impression_count", today);
      opts.followers = !hasRow(accountId, "followers", today);
    }
    try {
      const { snapshots, posts, skipped } = await adapter.fetchMetrics(ac, opts);
      const perPost = await readPostMetrics(ac, adapter, accountId, { postDays });
      let stored = 0;
      let postStored = 0;
      const totals = {};
      const tx = db.transaction(() => {
        for (const s of snapshots) {
          if (s.targetType === "post") {
            const pub = db
              .prepare(
                "SELECT p.id FROM publications p JOIN post_variants v ON v.id = p.variant_id WHERE p.external_post_id = ? AND v.account_id = ?",
              )
              .get(s.externalId, accountId);
            totals[s.metric] = (totals[s.metric] ?? 0) + s.value;
            if (!pub) continue;
            upsert.run("post", pub.id, s.metric, s.date, s.value, ac.account.platform);
          } else {
            upsert.run("account", accountId, s.metric, s.date, s.value, ac.account.platform);
          }
          stored++;
        }
        // Account-level roll-up of recent posts' public metrics (X).
        for (const [m, v] of Object.entries(totals))
          upsert.run("account", accountId, `recent_posts.${m}`, today, v, ac.account.platform);
        // Per-publication insights (Meta): keyed to the publications they were read for, no
        // roll-up (the account-level daily insights already cover the account).
        if (perPost?.snapshots.length) {
          const ids = new Map();
          for (const p of perPost.pubs)
            ids.set(String(p.externalId), [...(ids.get(String(p.externalId)) ?? []), p.id]);
          for (const s of perPost.snapshots)
            for (const id of ids.get(String(s.externalId)) ?? []) {
              upsert.run("post", id, s.metric, s.date, s.value, ac.account.platform);
              postStored++;
            }
        }
      });
      tx();
      // Adapters that read the account's own posts to compute metrics (X) hand them back, so
      // they also show in the Unified Inbox without another (billed) read.
      const inboxPosts = posts?.length
        ? storeInboxItems(
            db,
            accountId,
            posts.map((p) => ownPostItem(ac, p)),
            now().toISOString(),
          )
        : null;
      audit({
        actor: "system",
        action: "sync.metrics",
        resource: `account:${accountId}`,
        detail: {
          snapshots: snapshots.length,
          stored,
          ...(inboxPosts ? { inboxPosts } : {}),
          ...(ac.account.platform === "x"
            ? { xReads: { posts: opts.posts, followers: opts.followers } }
            : {}),
          ...(skipped?.length ? { skipped } : {}),
          ...(perPost
            ? {
                postMetrics: {
                  publications: perPost.pubs.length,
                  read: perPost.read,
                  stored: postStored,
                  ...(perPost.failed.length ? { failed: perPost.failed.slice(0, 20) } : {}),
                  ...(perPost.error ? { error: perPost.error } : {}),
                },
              }
            : {}),
        },
      });
      return {
        accountId,
        snapshots: snapshots.length,
        stored,
        skipped: skipped ?? [],
        ...(perPost
          ? {
              postMetrics: {
                publications: perPost.pubs.length,
                read: perPost.read,
                stored: postStored,
                failed: perPost.failed,
                ...(perPost.error ? { error: perPost.error } : {}),
              },
            }
          : {}),
      };
    } catch (err) {
      if (err.kind === "auth") {
        connections.markError(accountId, err);
        err.permanent = true; // retrying won't help until the account is reconnected
      }
      throw err;
    }
  }

  /**
   * One step of the history backfill for an account: up to `perJob` ranged requests walking back
   * from `cursor` (exclusive, YYYY-MM-DD; default today UTC), then queues the next step after a
   * pause. Upserts only, skips days already stored, never writes point-in-time metrics, so it is
   * safe to re-run. Returns what it did and the next cursor (null when finished).
   */
  async function backfillStep(accountId, { cursor, run = "manual" } = {}) {
    const ac = connections.accountContext(accountId);
    // Don't call the provider (or its token endpoint) for an account that needs a reconnect.
    if (ac.account.status === "needs_reauth") return { accountId, skipped: "needs_reauth" };
    const platform = ac.account.platform;
    const plan = BACKFILL[platform];
    if (!plan) return { accountId, done: true, reason: `No history API for ${platform}` };
    const adapter = getProvider(platform);
    // Local daily call budgets (LinkedIn): a backfill only uses spare calls and never eats into
    // what the day's syncs and posts need. Otherwise it waits for tomorrow's budget.
    const spare = ac.budget?.remaining?.();
    if (spare && Math.min(spare.member, spare.app) < (plan.minSpareCalls ?? 0)) {
      const t = now();
      const resume = new Date(
        Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1, 1, 0),
      );
      enqueue(db, {
        type: "backfill_metrics",
        payload: { accountId, cursor: cursor ?? null, run },
        runAt: resume,
        idempotencyKey: `backfill_metrics:${run}:${accountId}:${cursor ?? "start"}:defer:${isoDay(resume)}`,
        maxAttempts: 3,
      });
      audit({
        actor: "system",
        action: "backfill.metrics",
        resource: `account:${accountId}`,
        detail: { run, deferred: resume.toISOString(), spare },
      });
      return { accountId, deferred: resume.toISOString(), spare };
    }
    const primary = METRIC_MAP[platform]?.views?.daily;
    const today = utcMidnight(now());
    const oldest = new Date(today.getTime() - plan.days * DAY_MS);
    let end = cursor ? utcMidnight(`${cursor}T00:00:00Z`) : today;
    let stored = 0;
    let requests = 0;
    let skippedRanges = 0;
    const notes = [];
    for (let i = 0; i < plan.perJob && end > oldest; i++) {
      const start = new Date(Math.max(oldest.getTime(), end.getTime() - plan.chunkDays * DAY_MS));
      const have = primary
        ? db
            .prepare(
              "SELECT COUNT(DISTINCT date) FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND metric = ? AND date >= ? AND date < ?",
            )
            .pluck()
            .get(accountId, primary, isoDay(start), isoDay(end))
        : 0;
      const want = Math.round((end - start) / DAY_MS);
      if (have >= want) {
        skippedRanges++;
      } else {
        requests++;
        try {
          const { snapshots, skipped } = await adapter.fetchMetrics(ac, {
            since: start,
            until: end,
            history: true,
          });
          db.transaction(() => {
            for (const s of snapshots) {
              if (s.targetType !== "account" || POINT_IN_TIME.has(s.metric)) continue;
              upsert.run("account", accountId, s.metric, s.date, s.value, platform);
              stored++;
            }
          })();
          if (skipped?.length) notes.push(...skipped);
        } catch (err) {
          // Out-of-retention or refused ranges: note and keep walking. Rate limits, outages and
          // auth errors stop this step; the job runner retries it with backoff.
          if (!["invalid", "permission", "not_found"].includes(err.kind)) {
            if (err.kind === "auth") {
              connections.markError(accountId, err);
              err.permanent = true; // retrying won't help until the account is reconnected
            }
            throw err;
          }
          notes.push({ range: [isoDay(start), isoDay(end)], error: err.message });
        }
      }
      end = start;
    }
    const next = end > oldest ? isoDay(end) : null;
    audit({
      actor: "system",
      action: "backfill.metrics",
      resource: `account:${accountId}`,
      detail: {
        run,
        to: cursor ?? isoDay(today),
        from: isoDay(end),
        requests,
        stored,
        skippedRanges,
        done: !next,
        ...(notes.length ? { skipped: notes.slice(0, 10) } : {}),
      },
    });
    if (next)
      enqueue(db, {
        type: "backfill_metrics",
        payload: { accountId, cursor: next, run },
        runAt: new Date(now().getTime() + plan.gapMs),
        idempotencyKey: `backfill_metrics:${run}:${accountId}:${next}`,
        maxAttempts: 3,
      });
    return { accountId, requests, stored, skippedRanges, next, done: !next };
  }

  /** Queue a backfill run for accounts (the job chain then walks back on its own). */
  function startBackfill(accountIds, run = `manual-${now().getTime()}`) {
    const jobs = [];
    for (const accountId of accountIds) {
      const platform = connections.accountContext(accountId).account.platform;
      if (!BACKFILL[platform]) continue;
      jobs.push({
        accountId,
        platform,
        jobId: enqueue(db, {
          type: "backfill_metrics",
          payload: { accountId, run },
          runAt: now(),
          idempotencyKey: `backfill_metrics:${run}:${accountId}:start`,
          maxAttempts: 3,
        }),
      });
    }
    return { run, jobs };
  }

  function summary({ days = 30, workspaceId } = {}) {
    const from = new Date(now().getTime() - days * 86400_000).toISOString().slice(0, 10);
    const accounts = connections
      .listAccounts({ workspaceId })
      .filter((a) => a.status !== "disconnected");
    return accounts.map((a) => {
      const rows = db
        .prepare(
          "SELECT metric, date, value FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND date >= ? ORDER BY date",
        )
        .all(a.id, from);
      const metrics = {};
      for (const r of rows) (metrics[r.metric] ??= []).push({ date: r.date, value: r.value });
      return { accountId: a.id, platform: a.platform, account: a.handle ?? a.displayName, metrics };
    });
  }

  function postMetrics(postId) {
    return db
      .prepare(
        `SELECT m.metric, m.date, m.value, v.account_id FROM metric_snapshots m JOIN publications p ON p.id = m.target_id JOIN post_variants v ON v.id = p.variant_id
         WHERE m.target_type = 'post' AND v.post_id = ? ORDER BY m.date`,
      )
      .all(postId);
  }

  /**
   * Dashboard overview for a period: KPI totals vs the previous period, daily series, top posts
   * and a per-account table. Only metrics the platforms actually report are used; anything not
   * collected is null and explained in `notes` / `source`.
   *  - Period sums and deltas use `daily` metrics only. Lifetime totals (X, TikTok) are shown per
   *    account and charted as their day-over-day change, never summed into a period.
   *  - A delta compares only accounts with daily data on >= MIN_COVERAGE of the previous
   *    period's days; with none, the delta is null and `deltaNote` says why.
   */
  function overview({ days = 30, workspaceId } = {}) {
    const end = new Date(now().getTime());
    const day = isoDay;
    const from = new Date(end.getTime() - days * DAY_MS);
    const prevFrom = new Date(from.getTime() - days * DAY_MS);
    const dates = [];
    for (let i = days - 1; i >= 0; i--) dates.push(day(new Date(end.getTime() - i * DAY_MS)));
    const accounts = connections
      .listAccounts({ workspaceId })
      .filter((a) => a.status !== "disconnected");
    const seriesStmt = db.prepare(
      "SELECT date, value FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND metric = ? AND date > ? AND date <= ? ORDER BY date",
    );
    /** Rows for one metric, or per-date sums of several (dates where every one is present). */
    const series = (accountId, metric, a, b) => {
      const list = asList(metric);
      if (list.length === 1) return seriesStmt.all(accountId, list[0], day(a), day(b));
      const byDate = new Map();
      for (const m of list)
        for (const r of seriesStmt.all(accountId, m, day(a), day(b))) {
          const e = byDate.get(r.date) ?? { date: r.date, value: 0, n: 0 };
          e.value += r.value;
          e.n++;
          byDate.set(r.date, e);
        }
      return [...byDate.values()]
        .filter((e) => e.n === list.length)
        .sort((x, y) => (x.date < y.date ? -1 : 1))
        .map(({ date, value }) => ({ date, value }));
    };
    const latestStmt = db.prepare(
      "SELECT value FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND metric = ? AND date <= ? ORDER BY date DESC LIMIT 1",
    );
    const latest = (accountId, metric, b) => {
      const list = asList(metric);
      if (!list.length) return null;
      const v = list.map((m) => latestStmt.pluck().get(accountId, m, day(b)));
      return v.every((x) => x == null) ? null : v.reduce((n, x) => n + (x ?? 0), 0);
    };
    const sumOf = (rows) => (rows.length ? rows.reduce((n, r) => n + r.value, 0) : null);
    const coverage = (rows) => new Set(rows.map((r) => r.date)).size / days;
    /** Day-over-day change of a lifetime total, on the chart dates (null when a day is missing). */
    const dailyChange = (accountId, metric) => {
      const rows = series(accountId, metric, new Date(from.getTime() - DAY_MS), end);
      const byDate = new Map(rows.map((r) => [r.date, r.value]));
      return dates.map((d) => {
        const prev = byDate.get(day(new Date(Date.parse(`${d}T00:00:00Z`) - DAY_MS)));
        const cur = byDate.get(d);
        if (cur == null || prev == null) return null;
        // The "recent posts" window shifts as posts are added; a drop is not a negative view.
        return Math.max(0, cur - prev);
      });
    };
    const count = (sql, accountId, a, b) =>
      db.prepare(sql).pluck().get(accountId, a.toISOString(), b.toISOString());
    const POSTS_SQL =
      "SELECT COUNT(*) FROM publications p JOIN post_variants v ON v.id = p.variant_id WHERE v.account_id = ? AND p.published_at > ? AND p.published_at <= ?";
    const MENTIONS_SQL =
      "SELECT COUNT(*) FROM inbox_items WHERE account_id = ? AND type = 'mention' AND received_at > ? AND received_at <= ?";
    const onDates = (rows) => dates.map((d) => rows.find((r) => r.date === d)?.value ?? null);

    const rows = accounts.map((a) => {
      const map = METRIC_MAP[a.platform] ?? {};
      const dailyRows = (m, x, y) => (map[m]?.daily ? series(a.id, map[m].daily, x, y) : []);
      const cur = {
        views: dailyRows("views", from, end),
        engagements: dailyRows("engagements", from, end),
        watchMinutes: dailyRows("watchMinutes", from, end),
      };
      // Prefer official daily insights when the account has any in this period (TikTok
      // Accounts API). Otherwise fall back to Display API lifetime totals.
      const kind =
        map.views?.daily && cur.views.length
          ? "daily"
          : map.views?.lifetime
            ? "lifetime"
            : map.views?.daily
              ? "daily"
              : null;
      const prev = {
        views: dailyRows("views", prevFrom, from),
        engagements: dailyRows("engagements", prevFrom, from),
        watchMinutes: dailyRows("watchMinutes", prevFrom, from),
      };
      const views = sumOf(cur.views);
      const prevViews = sumOf(prev.views);
      const eng = sumOf(cur.engagements);
      const prevEng = sumOf(prev.engagements);
      const lifetimeViews = kind === "lifetime" ? latest(a.id, map.views.lifetime, end) : null;
      const lifetimeEngagements =
        kind === "lifetime" ? latest(a.id, map.engagements?.lifetime, end) : null;
      const fRows = map.followers ? series(a.id, map.followers, from, end) : [];
      const followers = map.followers ? latest(a.id, map.followers, end) : null;
      const prevFollowers = map.followers ? latest(a.id, map.followers, from) : null;
      let chartViews;
      let chartEng;
      if (kind === "lifetime") {
        chartViews = dailyChange(a.id, map.views.lifetime);
        chartEng = map.engagements?.lifetime
          ? dailyChange(a.id, map.engagements.lifetime)
          : dates.map(() => null);
      } else {
        chartViews = onDates(cur.views);
        chartEng = onDates(cur.engagements);
      }
      const notice =
        a.platform === "tiktok" && followers == null
          ? "Reconnect TikTok to grant user.info.stats (follower, likes and video counts)."
          : null;
      return {
        accountId: a.id,
        platform: a.platform,
        account: a.handle ?? a.displayName,
        label: a.handle ? `@${a.handle}` : (a.displayName ?? `#${a.id}`),
        followers,
        growth:
          followers != null && prevFollowers
            ? ((followers - prevFollowers) / prevFollowers) * 100
            : null,
        viewsKind: kind,
        views,
        prevViews,
        lifetimeViews,
        lifetimeEngagements,
        impressions: map.impressionsAreViews ? "views" : null,
        watchMinutes: map.watchMinutes ? sumOf(cur.watchMinutes) : null,
        prevWatchMinutes: map.watchMinutes ? sumOf(prev.watchMinutes) : null,
        coverage: {
          views: kind === "daily" ? coverage(cur.views) : null,
          prevViews: kind === "daily" ? coverage(prev.views) : null,
          prevWatchMinutes: map.watchMinutes ? coverage(prev.watchMinutes) : null,
        },
        posts: count(POSTS_SQL, a.id, from, end),
        prevPosts: count(POSTS_SQL, a.id, prevFrom, from),
        mentions: count(MENTIONS_SQL, a.id, from, end),
        prevMentions: count(MENTIONS_SQL, a.id, prevFrom, from),
        engagements: eng,
        prevEngagements: prevEng,
        engRate:
          kind === "lifetime"
            ? lifetimeViews && lifetimeEngagements != null
              ? (lifetimeEngagements / lifetimeViews) * 100
              : null
            : views && eng != null
              ? (eng / views) * 100
              : null,
        prevEngRate: prevViews && prevEng != null ? (prevEng / prevViews) * 100 : null,
        source: map.source ?? "Not collected yet",
        notice,
        daily: {
          views: chartViews,
          viewsDerived: kind === "lifetime",
          engagements: chartEng,
          followers: onDates(fRows),
          watchMinutes: map.watchMinutes ? onDates(cur.watchMinutes) : dates.map(() => null),
        },
      };
    });
    const nums = (list, k) => list.map((r) => r[k]).filter((x) => typeof x === "number");
    const sum = (list, k) => {
      const v = nums(list, k);
      return v.length ? v.reduce((n, x) => n + x, 0) : null;
    };
    const total = (k) => sum(rows, k);
    // Accounts whose previous period is covered well enough to compare against.
    const comparable = (covKey, curKey, prevKey) =>
      rows.filter(
        (r) =>
          (r.coverage[covKey] ?? 0) >= MIN_COVERAGE &&
          typeof r[curKey] === "number" &&
          typeof r[prevKey] === "number",
      );
    const NOT_ENOUGH = "not enough history";
    const pctDelta = (list, curKey, prevKey) => {
      if (!list.length) return { delta: null, deltaNote: NOT_ENOUGH, compared: 0 };
      const c = sum(list, curKey);
      const p = sum(list, prevKey);
      return {
        delta: p ? ((c - p) / p) * 100 : null,
        deltaNote: p ? null : NOT_ENOUGH,
        compared: list.length,
      };
    };
    const views = total("views");
    const eng = total("engagements");
    const engRate = views && eng != null ? (eng / views) * 100 : null;
    const viewCmp = comparable("prevViews", "views", "prevViews");
    const engCmp = viewCmp.filter(
      (r) => typeof r.engagements === "number" && typeof r.prevEngagements === "number",
    );
    const cmpRate = (k1, k2) => {
      const v = sum(engCmp, k1);
      const e = sum(engCmp, k2);
      return v && e != null ? (e / v) * 100 : null;
    };
    const rateNow = cmpRate("views", "engagements");
    const ratePrev = cmpRate("prevViews", "prevEngagements");
    const lifetimeRows = rows.filter((r) => r.viewsKind === "lifetime");
    // Combined followers: carry each account's last known count forward inside the period, so
    // the line does not dip on days one platform skipped.
    const carried = rows.map((r) => {
      let last = null;
      return r.daily.followers.map((v) => (v != null ? (last = v) : last));
    });
    const combine = (k) =>
      dates.map((_, i) => {
        const v = rows
          .filter((r) => !(k === "views" || k === "engagements") || r.viewsKind === "daily")
          .map((r) => r.daily[k][i])
          .filter((x) => x != null);
        return v.length ? v.reduce((n, x) => n + x, 0) : null;
      });
    const kpis = {
      followers: {
        value: total("followers"),
        delta: null,
        reporting: rows.filter((r) => r.followers != null).length,
      },
      views: {
        value: views,
        ...pctDelta(viewCmp, "views", "prevViews"),
        reporting: rows.filter((r) => r.views != null).length,
        lifetime: lifetimeRows.length
          ? {
              accounts: lifetimeRows.length,
              value: sum(lifetimeRows, "lifetimeViews"),
              note: "X and TikTok report lifetime totals over recent posts; not included in period totals.",
            }
          : null,
      },
      impressions: {
        // Only platforms that explicitly equate impressions to views. YouTube views are
        // not ad impressions and are not included here.
        value: sum(
          rows.filter((r) => r.impressions === "views"),
          "views",
        ),
        delta: null,
        reporting: rows.filter((r) => r.impressions === "views" && r.views != null).length,
        note: "Meta reports views instead of impressions. YouTube ad impressions are not collected.",
      },
      watchMinutes: {
        value: total("watchMinutes"),
        ...pctDelta(
          comparable("prevWatchMinutes", "watchMinutes", "prevWatchMinutes"),
          "watchMinutes",
          "prevWatchMinutes",
        ),
        reporting: rows.filter((r) => r.watchMinutes != null).length,
      },
      posts: {
        value: total("posts") ?? 0,
        delta: (total("posts") ?? 0) - (total("prevPosts") ?? 0),
        deltaKind: "abs",
      },
      mentions: {
        value: total("mentions") ?? 0,
        delta: (() => {
          const c = total("mentions");
          const p = total("prevMentions");
          return c != null && p ? ((c - p) / p) * 100 : null;
        })(),
      },
      engagementRate: {
        value: engRate,
        delta: rateNow != null && ratePrev != null ? rateNow - ratePrev : null,
        deltaNote: rateNow != null && ratePrev != null ? null : NOT_ENOUGH,
        deltaKind: "pts",
      },
    };
    const engSeries = combine("engagements");
    const viewSeries = combine("views");
    const topPosts = db
      .prepare(
        `SELECT p.id AS publicationId, v.post_id AS postId, v.text, a.platform, p.url, MAX(m.value) AS views
         FROM metric_snapshots m JOIN publications p ON p.id = m.target_id JOIN post_variants v ON v.id = p.variant_id JOIN social_accounts a ON a.id = v.account_id
         WHERE m.target_type = 'post' AND m.metric IN ('impression_count','views','reach','post_media_view','impressions','view_count') AND p.published_at > ?
           AND v.post_id IN (SELECT id FROM posts WHERE workspace_id = ? AND deleted_at IS NULL)
         GROUP BY p.id ORDER BY views DESC LIMIT 5`,
      )
      .all(from.toISOString(), workspaceId);
    return {
      days,
      from: day(from),
      to: day(end),
      dates,
      kpis,
      series: {
        combined: {
          views: viewSeries,
          eng: viewSeries.map((v, i) =>
            v && engSeries[i] != null ? (engSeries[i] / v) * 100 : null,
          ),
          followers: dates.map((_, i) => {
            const v = carried.map((c) => c[i]).filter((x) => x != null);
            return v.length ? v.reduce((n, x) => n + x, 0) : null;
          }),
          watchMinutes: combine("watchMinutes"),
        },
        perAccount: rows.map((r) => ({
          accountId: r.accountId,
          platform: r.platform,
          label: r.label,
          derived: r.daily.viewsDerived ? "daily change in lifetime totals of recent posts" : null,
          views: r.daily.views,
          eng: r.daily.views.map((v, i) =>
            v && r.daily.engagements[i] != null ? (r.daily.engagements[i] / v) * 100 : null,
          ),
          followers: r.daily.followers,
          watchMinutes: r.daily.watchMinutes,
        })),
      },
      topPosts,
      accounts: rows.map(({ daily: _daily, ...r }) => r),
      notes: [
        "Meta replaced “impressions” with “views” (Instagram Apr 2025, Facebook Pages Nov 2025), so Facebook and Instagram rows show views.",
        "X and TikTok only report lifetime counts per post. Their views and engagements are lifetime totals over your recent posts: shown per account, left out of period totals and deltas, and charted as the day-over-day change (approximate, since the set of recent posts shifts).",
        "Changes vs the previous period only compare accounts with daily data on at least 80% of that period's days; otherwise they show “not enough history”.",
        "YouTube Analytics data lags 2-3 days, so the last days of the period fill in later.",
        "YouTube contributes views, watch minutes, engagements (likes + comments + shares) and subscriber counts. YouTube ad impressions are a different Analytics metric and are not collected or labelled as views.",
      ],
    };
  }

  return { syncAccount, backfillStep, startBackfill, summary, postMetrics, overview };
}
