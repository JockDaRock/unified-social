import { xDiscover, igDiscover, ProviderError, brightdata as bdP } from "@unified-social/providers";
import { agentBdGuard, WARN_PLATFORMS } from "./brightdata.js";
import { badRequest, notFound, HttpError } from "./http-errors.js";
import { extractJson } from "./assist.js";

/**
 * Trends and Influencers collectors (docs/PLATFORM-NOTES.md, "Trends & Influencers").
 *
 * Sources
 *  - Instagram hashtag search (free; Facebook Login IG account + Instagram Public Content Access).
 *    Max 30 unique hashtags per IG account per 7 days, tracked in ig_hashtag_usage.
 *  - X recent search + recent counts (billed): opt-in per topic by the owner, capped by the
 *    install-wide X spending cap (usage ledger), refreshed at most every trends.xRefreshHours.
 *  - Instagram Business Discovery (free) for creators you track by @username.
 *  - X user lookup + posts (billed) for X creators you track by @username.
 *  - Bright Data (opt-in, paid, owner only): TikTok / Reddit keyword posts for Trends and TikTok
 *    creator search, and public TikTok / LinkedIn / Facebook profiles you track. Runs are
 *    triggered here and finished by the background job runner (services/brightdata.js).
 * Every refresh writes snapshots, so momentum and sparklines come from history we keep locally.
 * Nothing here publishes or sends: ideas become 'suggested' posts, replies become drafts.
 */
const DAY = 86_400_000;
const WINDOW_MS = { "24h": DAY, "7d": 7 * DAY, "30d": 30 * DAY };
const MIN_REFRESH_GAP_MS = 10 * 60_000;
export const UNSUPPORTED_PLATFORMS = {
  tiktok:
    "TikTok's official API doesn't allow building your own creator-discovery tool. Tracking TikTok creators needs Bright Data with TikTok turned on (Settings → Bright Data).",
  linkedin:
    "LinkedIn has no public API for members or their posts. Tracking LinkedIn profiles needs Bright Data with LinkedIn turned on (Settings → Bright Data).",
  facebook:
    "Facebook has no public API for searching people or their posts. Tracking public Facebook Pages needs Bright Data with Facebook turned on (Settings → Bright Data).",
  reddit: "Reddit is opt-in and not part of influencer discovery yet.",
};
/** Platforms where creators are tracked through Bright Data. */
const BD_CREATOR_PLATFORMS = ["tiktok", "linkedin", "facebook"];
/** Platforms Bright Data searches by keyword for Trends. */
const BD_TREND_PLATFORMS = ["tiktok", "reddit"];
const PLATFORM_LABEL = {
  instagram: "Instagram",
  x: "X",
  tiktok: "TikTok",
  reddit: "Reddit",
  linkedin: "LinkedIn",
  facebook: "Facebook",
};
/** Human label for where a row came from (shown on trend and influencer data). */
export const SOURCE_LABEL = {
  ig_hashtag: "Instagram",
  ig_business_discovery: "Instagram",
  x_search: "X",
  x_user_lookup: "X",
  brightdata: "Bright Data",
  bd_tiktok: "Bright Data",
  bd_reddit: "Bright Data",
};

export function compact(n) {
  if (n == null || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  const a = Math.abs(v);
  if (a >= 1e9) return `${trim(v / 1e9)}B`;
  if (a >= 1e6) return `${trim(v / 1e6)}M`;
  if (a >= 1e4) return `${Math.round(v / 1e3)}K`;
  if (a >= 1e3) return `${trim(v / 1e3)}K`;
  return String(Math.round(v));
}
const trim = (x) => (Math.round(x * 10) / 10).toString();
export function ago(iso, nowMs) {
  if (!iso) return "";
  const s = Math.max(0, (nowMs - new Date(iso).getTime()) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < DAY / 1000) return `${Math.round(s / 3600)}h`;
  if (s < (30 * DAY) / 1000) return `${Math.round(s / 86400)}d`;
  return `${Math.round(s / (30 * 86400))}mo`;
}
const json = (s, d) => {
  try {
    return s ? JSON.parse(s) : d;
  } catch {
    return d;
  }
};

/** Topic name + keywords, de-duplicated (case-insensitive), at most `max`. */
export function termsOf(topic, max = 5) {
  const out = [];
  for (const t of [topic.name, ...json(topic.keywords, [])]) {
    const v = String(t ?? "").trim();
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
  }
  return out.slice(0, max);
}

/** Does `text` mention `term`? "#ColdFoam" also matches "cold foam" / "coldfoam". */
export function mentions(text, term) {
  const t = String(text ?? "").toLowerCase();
  const raw = String(term).toLowerCase().replace(/^#/, "").trim();
  if (!raw) return false;
  return t.includes(raw) || t.replace(/[\s_-]+/g, "").includes(raw.replace(/[\s_-]+/g, ""));
}

/** Relevance 0..100: 70% share of recent posts mentioning a subject term, 30% engagement (5% = max). */
export function relevanceScore(posts, terms, engRatePct) {
  if (!posts.length) return 0;
  const share = posts.filter((p) => terms.some((t) => mentions(p.text, t))).length / posts.length;
  const eng = engRatePct == null ? 0 : Math.min(1, engRatePct / 5);
  return Math.round(100 * (0.7 * share + 0.3 * eng));
}

/**
 * Momentum (% change) from snapshot history: latest vs the newest snapshot at least ~one window
 * older. Falls back to X daily counts (complete days only) when history is too short.
 */
export function momentumOf(snaps, window, series = []) {
  if (!snaps.length) return null;
  const latest = snaps[snaps.length - 1];
  const w = WINDOW_MS[window] ?? WINDOW_MS["7d"];
  const cutoff = new Date(latest.captured_at).getTime() - w * 0.9;
  const base = [...snaps].reverse().find((s) => new Date(s.captured_at).getTime() <= cutoff);
  if (base && base.volume > 0)
    return Math.round(((latest.volume - base.volume) / base.volume) * 100);
  const full = series.slice(0, -1).map((b) => b.count ?? 0); // last bucket is the partial day
  if (window === "24h" && full.length >= 2) {
    const [a, b] = full.slice(-2);
    return a > 0 ? Math.round(((b - a) / a) * 100) : null;
  }
  if (window === "7d" && full.length >= 4) {
    const half = Math.floor(full.length / 2);
    const first = full.slice(0, half).reduce((s, v) => s + v, 0);
    const second = full.slice(full.length - half).reduce((s, v) => s + v, 0);
    return first > 0 ? Math.round(((second - first) / first) * 100) : null;
  }
  return null;
}

export function createDiscoverService({
  db,
  config,
  connections,
  posts,
  ai,
  audit,
  now,
  brightdata,
}) {
  const cfg = () => ({
    refreshHours: 12,
    xRefreshHours: 24,
    xMaxResults: 10,
    igMediaLimit: 25,
    maxTerms: 5,
    ...(config.trends ?? {}),
  });
  const nowMs = () => now().getTime();
  const safePost = (id) => {
    try {
      return posts.getPost(id);
    } catch {
      return null;
    }
  };
  const iso = () => now().toISOString();

  // ---------- accounts & sources ----------
  const connected = (ws) =>
    connections.listAccounts({ workspaceId: ws }).filter((a) => a.status === "connected");
  const igAccount = (ws) =>
    connected(ws).find((a) => a.platform === "instagram" && a.connector !== "instagram_login");
  const igLoginOnly = (ws) =>
    !igAccount(ws) && connected(ws).some((a) => a.platform === "instagram");
  const xAccount = (ws) => connected(ws).find((a) => a.platform === "x");

  function igBudget(accountId) {
    const since = new Date(nowMs() - 7 * DAY).toISOString();
    const used = db
      .prepare(
        "SELECT COUNT(*) FROM ig_hashtag_usage WHERE account_id = ? AND last_queried_at >= ?",
      )
      .pluck()
      .get(accountId, since);
    return { used, max: igDiscover.IG_HASHTAG_WEEKLY_MAX };
  }

  function estimate(topic) {
    const c = cfg();
    const terms = termsOf(topic, c.maxTerms).length;
    const perRefresh = terms * xDiscover.estimateTermRefresh(c.xMaxResults);
    const perMonth = perRefresh * Math.ceil((30 * 24) / Math.max(1, c.xRefreshHours));
    return {
      xPerRefreshUsd: round(perRefresh),
      xMonthlyUsd: round(perMonth),
      xRefreshHours: c.xRefreshHours,
      basis: `${terms} term(s) × (1 counts request + up to ${c.xMaxResults} posts + their authors), worst case at X's published prices; X deduplicates within a UTC day so real charges can be lower.`,
      ...bdEstimate(topic),
    };
  }

  /** Bright Data cost of one refresh of a topic: runs × max records × price (all billed). */
  function bdEstimate(topic) {
    if (!brightdata) return {};
    const c = brightdata.settings();
    const kind = topic.kind === "trend" ? "trend" : "creator_search";
    const platforms =
      topic.kind === "trend"
        ? brightdata.readyPlatforms(BD_TREND_PLATFORMS)
        : brightdata.readyPlatforms(["tiktok"]);
    const terms = termsOf(topic, cfg().maxTerms).length;
    const runs = terms * platforms.length;
    const records = runs * brightdata.recordsFor(kind);
    const perRefresh = records * c.pricePerRecordUsd;
    return {
      bdPlatforms: platforms,
      bdRecordsPerRefresh: records,
      bdPerRefreshUsd: round(perRefresh),
      bdMonthlyUsd: round(perRefresh * Math.ceil((30 * 24) / Math.max(1, c.refreshHours))),
      bdRefreshHours: c.refreshHours,
      bdBasis: platforms.length
        ? `${terms} term(s) × ${platforms.map((p) => PLATFORM_LABEL[p]).join(" + ")} × up to ${brightdata.recordsFor(kind)} records at $${c.pricePerRecordUsd} per record (Bright Data bills every delivered record).`
        : "Turn on TikTok or Reddit in Settings → Bright Data first.",
    };
  }

  function sources(ws, topic) {
    const ig = igAccount(ws);
    const x = xAccount(ws);
    const out = [];
    out.push({
      id: "ig_hashtag",
      name: "Instagram hashtags",
      built: true,
      available: Boolean(ig),
      enabled: Boolean(ig) && (topic ? Boolean(topic.ig_enabled) : true),
      cost: "free",
      budget: ig ? igBudget(ig.id) : null,
      note: ig
        ? `Uses @${ig.handle}. Needs the Instagram Public Content Access feature on your Meta app. Max 30 unique hashtags per 7 days.`
        : igLoginOnly(ws)
          ? "Your Instagram account uses Instagram Login; hashtag search needs the Facebook Login (Meta) connector."
          : "Connect an Instagram professional account through Meta (Facebook Login).",
    });
    const est = topic ? estimate(topic) : null;
    out.push({
      id: "x_search",
      name: "X search",
      built: true,
      available: Boolean(x),
      enabled: Boolean(x) && Boolean(topic?.x_enabled),
      cost: est ? `≈ $${est.xPerRefreshUsd.toFixed(3)} per refresh` : "billed per post read",
      estimate: est,
      note: x
        ? topic?.x_enabled
          ? `On for this topic: refreshed every ${cfg().xRefreshHours}h, counted against your X spending cap.`
          : "Off for this topic. Turn it on to add X posts (billed; counts against your X spending cap)."
        : "Connect X to add X search (billed per post read).",
    });
    out.push(bdSource(topic, BD_TREND_PLATFORMS));
    return out;
  }

  function bdSource(topic, platforms) {
    const on = brightdata?.readyPlatforms(platforms) ?? [];
    const set = brightdata?.settings();
    const est = topic ? estimate(topic) : null;
    return {
      id: "brightdata",
      name: "Bright Data (opt-in)",
      built: true,
      available: on.length > 0,
      enabled: on.length > 0 && Boolean(topic?.bd_enabled),
      platforms: on,
      cost: est?.bdPlatforms?.length
        ? `≈ $${est.bdPerRefreshUsd.toFixed(3)} per refresh`
        : "billed per record",
      estimate: est
        ? {
            bdPerRefreshUsd: est.bdPerRefreshUsd,
            bdMonthlyUsd: est.bdMonthlyUsd,
            bdRefreshHours: est.bdRefreshHours,
            bdRecordsPerRefresh: est.bdRecordsPerRefresh,
            basis: est.bdBasis,
          }
        : null,
      warning:
        on
          .map((p) => WARN_PLATFORMS[p])
          .filter(Boolean)
          .join(" ") || null,
      note: !set?.enabled
        ? "Paid third-party public data. Turn it on in Settings → Bright Data (your own API key)."
        : !on.length
          ? `Turn on ${platforms.map((p) => PLATFORM_LABEL[p]).join(" or ")} in Settings → Bright Data.`
          : topic?.bd_enabled
            ? `On for this topic (${on.map((p) => PLATFORM_LABEL[p]).join(", ")}): at most every ${set.refreshHours}h, counted against your Bright Data spending cap.`
            : `Off for this topic. Turn it on to add ${on.map((p) => PLATFORM_LABEL[p]).join(" and ")} posts (billed per record).`,
    };
  }

  // ---------- topics ----------
  const topicRow = (id) => db.prepare("SELECT * FROM topics WHERE id = ?").get(id);
  const publicTopic = (t) => ({
    id: t.id,
    name: t.name,
    kind: t.kind,
    keywords: json(t.keywords, []),
    terms: termsOf(t, cfg().maxTerms),
    xEnabled: Boolean(t.x_enabled),
    igEnabled: Boolean(t.ig_enabled),
    bdEnabled: Boolean(t.bd_enabled),
    lastRefreshedAt: [t.last_ig_at, t.last_x_at, t.last_bd_at].filter(Boolean).sort().pop() ?? null,
    lastBrightDataAt: t.last_bd_at ?? null,
    brightDataRunsActive: brightdata
      ? db
          .prepare(
            "SELECT COUNT(*) FROM brightdata_runs WHERE topic_id = ? AND status IN ('queued','running')",
          )
          .pluck()
          .get(t.id)
      : 0,
    lastError: t.last_error ?? null,
    estimate: estimate(t),
  });
  const listTopics = (kind, ws) =>
    db
      .prepare("SELECT * FROM topics WHERE kind = ? AND workspace_id = ? ORDER BY id")
      .all(kind, ws)
      .map(publicTopic);
  function findTopic(ws, kind, name) {
    const rows = db
      .prepare("SELECT * FROM topics WHERE kind = ? AND workspace_id = ? ORDER BY id")
      .all(kind, ws);
    if (!name) return rows[0] ?? null;
    if (/^\d+$/.test(String(name))) {
      const byId = rows.find((r) => r.id === Number(name));
      if (byId) return byId;
    }
    return rows.find((r) => r.name.toLowerCase() === String(name).toLowerCase()) ?? null;
  }

  function createTopic(ws, { name, kind = "trend", keywords = [] }, principal) {
    const n = String(name ?? "").trim();
    if (!n) throw badRequest("Topic name is required.");
    const dup = db
      .prepare(
        "SELECT id FROM topics WHERE kind = ? AND lower(name) = lower(?) AND workspace_id = ?",
      )
      .get(kind, n, ws);
    if (dup) throw badRequest(`You already follow “${n}”.`);
    const r = db
      .prepare(
        "INSERT INTO topics (name, keywords, kind, created_at, workspace_id) VALUES (?, ?, ?, ?, ?)",
      )
      .run(n, JSON.stringify(keywords), kind, iso(), ws);
    audit({
      actor: principal.actor,
      action: "topic.create",
      resource: `topic:${r.lastInsertRowid}`,
      detail: { name: n, kind },
    });
    return publicTopic(topicRow(Number(r.lastInsertRowid)));
  }

  /** Owner only (route): X costs money, so only the owner turns it on. */
  function updateTopic(id, patch, principal) {
    const t = topicRow(id);
    if (!t) throw notFound(`Topic ${id} not found`);
    const sets = [];
    const vals = [];
    if (patch.name !== undefined) {
      const n = String(patch.name).trim();
      if (!n) throw badRequest("Topic name is required.");
      sets.push("name = ?");
      vals.push(n);
    }
    if (patch.keywords !== undefined) {
      sets.push("keywords = ?");
      vals.push(JSON.stringify(patch.keywords));
    }
    if (patch.xEnabled !== undefined) {
      sets.push("x_enabled = ?");
      vals.push(patch.xEnabled ? 1 : 0);
    }
    if (patch.igEnabled !== undefined) {
      sets.push("ig_enabled = ?");
      vals.push(patch.igEnabled ? 1 : 0);
    }
    if (patch.bdEnabled !== undefined) {
      if (
        patch.bdEnabled &&
        !brightdata?.readyPlatforms(t.kind === "trend" ? BD_TREND_PLATFORMS : ["tiktok"]).length
      )
        throw badRequest(
          t.kind === "trend"
            ? "Turn on Bright Data and TikTok or Reddit in Settings → Bright Data first."
            : "Turn on Bright Data and TikTok in Settings → Bright Data first (creator search uses TikTok keyword posts).",
        );
      sets.push("bd_enabled = ?");
      vals.push(patch.bdEnabled ? 1 : 0);
    }
    if (sets.length)
      db.prepare(`UPDATE topics SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
    audit({
      actor: principal.actor,
      action: "topic.update",
      resource: `topic:${id}`,
      detail: { ...patch, keywords: patch.keywords?.length },
    });
    return publicTopic(topicRow(id));
  }

  // ---------- collection ----------
  const snapIns = () =>
    db.prepare(
      "INSERT INTO trend_snapshots (workspace_id, topic_id, term, source, volume, volume_kind, series, captured_at) VALUES (?,?,?,?,?,?,?,?)",
    );
  const postUpsert = () =>
    db.prepare(`INSERT INTO trend_posts (workspace_id, topic_id, term, source, platform, external_id,
        author_name, author_handle, author_external_id, author_followers, text, url, media_url, is_video,
        views, likes, comments, posted_at, captured_at)
      VALUES (@ws,@topic,@term,@source,@platform,@externalId,@authorName,@authorHandle,@authorId,
        @authorFollowers,@text,@url,@mediaUrl,@isVideo,@views,@likes,@comments,@postedAt,@at)
      ON CONFLICT(topic_id, platform, external_id) DO UPDATE SET term = excluded.term,
        views = excluded.views, likes = excluded.likes, comments = excluded.comments,
        media_url = excluded.media_url, captured_at = excluded.captured_at`);

  async function igTerm(topic, ac, term) {
    const tag = igDiscover.normalizeHashtag(term);
    if (!tag) return { term, skipped: "not a hashtag" };
    const since = new Date(nowMs() - 7 * DAY).toISOString();
    const row = db
      .prepare("SELECT * FROM ig_hashtag_usage WHERE account_id = ? AND hashtag = ?")
      .get(ac.account.id, tag);
    const counted = row && row.last_queried_at >= since;
    if (!counted && igBudget(ac.account.id).used >= igDiscover.IG_HASHTAG_WEEKLY_MAX)
      throw new ProviderError(
        `Instagram allows 30 unique hashtags per 7 days and this account has used them all; #${tag} will be tried again later.`,
        { provider: "instagram", kind: "quota" },
      );
    const id = row?.hashtag_id ?? (await igDiscover.hashtagId(ac, tag));
    const at = iso();
    db.prepare(
      `INSERT INTO ig_hashtag_usage (account_id, hashtag, hashtag_id, first_queried_at, last_queried_at)
        VALUES (?,?,?,?,?) ON CONFLICT(account_id, hashtag) DO UPDATE SET hashtag_id = excluded.hashtag_id,
        last_queried_at = excluded.last_queried_at,
        first_queried_at = CASE WHEN ig_hashtag_usage.last_queried_at < ? THEN excluded.first_queried_at ELSE ig_hashtag_usage.first_queried_at END`,
    ).run(ac.account.id, tag, id, at, at, since);
    if (!id) return { term, skipped: "hashtag not found" };
    const media = await igDiscover.hashtagTopMedia(ac, id, { limit: cfg().igMediaLimit });
    const volume = media.reduce((s, m) => s + (m.likes ?? 0) + (m.comments ?? 0), 0);
    db.transaction(() => {
      snapIns().run(
        topic.workspace_id,
        topic.id,
        term,
        "ig_hashtag",
        volume,
        "engagement",
        null,
        at,
      );
      const up = postUpsert();
      for (const m of media)
        up.run({
          ws: topic.workspace_id,
          topic: topic.id,
          term,
          source: "ig_hashtag",
          platform: "instagram",
          externalId: m.externalId,
          authorName: null,
          authorHandle: null,
          authorId: null,
          authorFollowers: null,
          text: m.text,
          url: m.url,
          mediaUrl: m.mediaUrl,
          isVideo: m.isVideo ? 1 : 0,
          views: m.views,
          likes: m.likes,
          comments: m.comments,
          postedAt: m.postedAt,
          at,
        });
    })();
    return { term, source: "ig_hashtag", posts: media.length, volume };
  }

  async function xTerm(topic, ac, term) {
    const at = iso();
    const counts = topic.kind === "trend" ? await xDiscover.countRecent(ac, term) : null;
    const found = await xDiscover.searchRecent(ac, term, {
      maxResults: cfg().xMaxResults,
      op: topic.kind === "trend" ? "trends.search_recent" : "influencers.search_recent",
    });
    db.transaction(() => {
      if (counts)
        snapIns().run(
          topic.workspace_id,
          topic.id,
          term,
          "x_search",
          counts.total,
          "posts",
          JSON.stringify(counts.series),
          at,
        );
      if (topic.kind === "trend") {
        const up = postUpsert();
        for (const p of found)
          up.run({
            ws: topic.workspace_id,
            topic: topic.id,
            term,
            source: "x_search",
            platform: "x",
            externalId: p.externalId,
            authorName: p.author?.name ?? null,
            authorHandle: p.author?.handle ?? null,
            authorId: p.author?.externalId ?? null,
            authorFollowers: p.author?.followers ?? null,
            text: p.text,
            url: p.url,
            mediaUrl: p.mediaUrl,
            isVideo: p.isVideo ? 1 : 0,
            views: p.views,
            likes: p.likes,
            comments: p.comments,
            postedAt: p.postedAt,
            at,
          });
      } else {
        for (const p of found) {
          if (!p.author?.handle) continue;
          const infId = upsertInfluencer(topic.workspace_id, "x", p.author, "x_search");
          linkSubject(infId, topic.id, "x_search");
          storeInfluencerPosts(infId, [p]);
        }
      }
    })();
    return { term, source: "x_search", posts: found.length, volume: counts?.total ?? null };
  }

  /**
   * Refresh one topic (trend topic or influencer subject). `ig` / `x` choose sources; by default
   * every enabled, available source runs. Errors are collected per source, never thrown, except
   * when nothing could run at all.
   */
  async function refreshTopic(id, { ig, x, bd, force = false, actor = "system" } = {}) {
    const topic = topicRow(id);
    if (!topic) throw notFound(`Topic ${id} not found`);
    const ws = topic.workspace_id;
    const last = [topic.last_ig_at, topic.last_x_at, topic.last_bd_at].filter(Boolean).sort().pop();
    if (!force && last && nowMs() - new Date(last).getTime() < MIN_REFRESH_GAP_MS)
      return {
        topicId: id,
        skipped: "refreshed less than 10 minutes ago",
        results: [],
        errors: [],
      };
    const terms = termsOf(topic, cfg().maxTerms);
    const results = [];
    const errors = [];
    const igAcc = igAccount(ws);
    const runIg = (ig ?? true) && topic.ig_enabled && igAcc;
    const willX = (x ?? true) && topic.x_enabled && xAccount(ws);
    const bdPlatforms =
      (bd ?? true) && topic.bd_enabled && brightdata
        ? brightdata.readyPlatforms(topic.kind === "trend" ? BD_TREND_PLATFORMS : ["tiktok"])
        : [];
    if (!runIg && !willX && !bdPlatforms.length)
      return {
        topicId: id,
        skipped:
          "No source is on and connected for this topic (Instagram through Meta, X or Bright Data turned on for it).",
        results: [],
        errors: [],
      };
    if (runIg) {
      const ac = connections.accountContext(igAcc.id);
      if (topic.kind === "trend") {
        for (const term of terms) {
          try {
            results.push(await igTerm(topic, ac, term));
          } catch (err) {
            errors.push(`Instagram: ${err.message}`);
            if (["auth", "permission", "rate_limit"].includes(err.kind)) break;
          }
        }
      } else {
        // Instagram hashtag media carry no username, so subjects refresh tracked IG creators.
        for (const inf of db
          .prepare(
            "SELECT i.* FROM influencers i JOIN influencer_subjects s ON s.influencer_id = i.id WHERE s.topic_id = ? AND i.platform = 'instagram'",
          )
          .all(id)) {
          try {
            await refreshIgCreator(ac, inf);
            results.push({ creator: inf.handle, source: "ig_business_discovery" });
          } catch (err) {
            errors.push(`Instagram @${inf.handle}: ${err.message}`);
            if (["auth", "permission", "rate_limit"].includes(err.kind)) break;
          }
        }
      }
      db.prepare("UPDATE topics SET last_ig_at = ? WHERE id = ?").run(iso(), id);
    }
    const xAcc = xAccount(ws);
    const runX = (x ?? true) && topic.x_enabled && xAcc;
    if (runX) {
      const ac = connections.accountContext(xAcc.id);
      for (const term of terms) {
        try {
          results.push(await xTerm(topic, ac, term));
        } catch (err) {
          errors.push(`X: ${err.message.replace(/^X: /, "")}`);
          if (["auth", "permission", "spend_cap", "rate_limit", "quota"].includes(err.kind)) break;
        }
      }
      db.prepare("UPDATE topics SET last_x_at = ? WHERE id = ?").run(iso(), id);
    }
    // Bright Data: triggers only (the job runner finishes the runs). At most every refreshHours.
    let runBd = false;
    if (bdPlatforms.length) {
      const hours = brightdata.settings().refreshHours;
      if (topic.last_bd_at && nowMs() - new Date(topic.last_bd_at).getTime() < hours * 3600_000) {
        results.push({
          source: "brightdata",
          skipped: `Bright Data runs at most every ${hours}h for a topic (last run ${ago(topic.last_bd_at, nowMs())} ago).`,
        });
      } else {
        runBd = true;
        db.prepare("UPDATE topics SET last_bd_at = ? WHERE id = ?").run(iso(), id);
        const kind = topic.kind === "trend" ? "trend" : "creator_search";
        outer: for (const platform of bdPlatforms)
          for (const term of terms) {
            try {
              const run = await brightdata.start({
                ws,
                kind,
                platform,
                topicId: id,
                term: term.replace(/^#/, ""),
                actor,
              });
              results.push({ term, source: "brightdata", platform, runId: run.id, pending: true });
            } catch (err) {
              errors.push(`Bright Data: ${err.message.replace(/^Bright Data: /, "")}`);
              if (["auth", "permission", "spend_cap", "rate_limit", "quota"].includes(err.kind))
                break outer;
            }
          }
      }
    }
    db.prepare("UPDATE topics SET last_error = ? WHERE id = ?").run(
      errors.length ? errors.join(" · ").slice(0, 2000) : null,
      id,
    );
    audit({
      actor: "system",
      action: "topic.refresh",
      resource: `topic:${id}`,
      detail: {
        results: results.length,
        errors: errors.length,
        ig: Boolean(runIg),
        x: Boolean(runX),
        brightdata: runBd,
      },
    });
    return {
      topicId: id,
      results,
      errors,
      ran: { ig: Boolean(runIg), x: Boolean(runX), brightdata: runBd },
    };
  }

  /** Background job: refresh topics whose sources are due (bounded per run). */
  async function refreshDue({ maxTopics = 10 } = {}) {
    const c = cfg();
    const due = (at, hours) => !at || nowMs() - new Date(at).getTime() >= hours * 3600_000;
    const out = [];
    for (const t of db.prepare("SELECT * FROM topics ORDER BY id").all()) {
      if (out.length >= maxTopics) break;
      const ig = Boolean(
        t.ig_enabled && igAccount(t.workspace_id) && due(t.last_ig_at, c.refreshHours),
      );
      const x = Boolean(
        t.x_enabled && xAccount(t.workspace_id) && due(t.last_x_at, c.xRefreshHours),
      );
      const bd = Boolean(
        t.bd_enabled &&
        brightdata?.readyPlatforms(t.kind === "trend" ? BD_TREND_PLATFORMS : ["tiktok"]).length &&
        due(t.last_bd_at, brightdata.settings().refreshHours),
      );
      if (!ig && !x && !bd) continue;
      out.push(await refreshTopic(t.id, { ig, x, bd, force: true }));
    }
    // Creators with daily Bright Data refresh turned on by the owner.
    if (brightdata)
      for (const inf of db
        .prepare("SELECT * FROM influencers WHERE bd_enabled = 1 AND tracked = 1 ORDER BY id")
        .all()) {
        if (out.length >= maxTopics * 2) break;
        if (!brightdata.ready(inf.platform)) continue;
        if (!due(inf.last_bd_at, brightdata.settings().refreshHours)) continue;
        try {
          out.push({ influencerId: inf.id, run: await startCreatorRun(inf, "system") });
        } catch (err) {
          out.push({ influencerId: inf.id, error: err.message });
          if (["auth", "spend_cap", "rate_limit", "quota"].includes(err.kind)) break;
        }
      }
    // Prune old raw posts; snapshots (small) are kept as history.
    const old = new Date(nowMs() - 30 * DAY).toISOString();
    db.prepare("DELETE FROM trend_posts WHERE captured_at < ?").run(old);
    return out;
  }
  const hasDueWork = () =>
    db
      .prepare(
        "SELECT 1 FROM topics WHERE x_enabled = 1 OR ig_enabled = 1 OR bd_enabled = 1 UNION SELECT 1 FROM influencers WHERE bd_enabled = 1 LIMIT 1",
      )
      .get() != null;

  // ---------- trends read model ----------
  function getTrends(ws, { topic: name, window = "7d" } = {}) {
    const topics = listTopics("trend", ws);
    const t = findTopic(ws, "trend", name);
    const srcs = sources(ws, t);
    const live = srcs.filter((s) => s.built && s.enabled);
    const base = {
      example: false,
      window,
      topics,
      topic: t ? publicTopic(t) : null,
      sources: srcs,
    };
    if (!t)
      return {
        ...base,
        configured: live.length > 0 || srcs.some((s) => s.built && s.available),
        reason: topics.length ? null : "Add a topic or hashtag to start following trends.",
        trends: [],
        posts: [],
        ideas: [],
      };
    const terms = termsOf(t, cfg().maxTerms);
    const snapsOf = db.prepare(
      "SELECT * FROM trend_snapshots WHERE topic_id = ? AND term = ? AND source = ? ORDER BY captured_at",
    );
    const trends = terms
      .map((term) => {
        const x = snapsOf.all(t.id, term, "x_search");
        const ig = snapsOf.all(t.id, term, "ig_hashtag");
        const bdSnaps = Object.fromEntries(
          BD_TREND_PLATFORMS.map((p) => [p, snapsOf.all(t.id, term, `bd_${p}`)]),
        );
        const bdAll = Object.values(bdSnaps).flat();
        if (!x.length && !ig.length && !bdAll.length) return null;
        const primary = x.length
          ? x
          : ig.length
            ? ig
            : (Object.values(bdSnaps).find((a) => a.length) ?? []);
        const latest = primary[primary.length - 1];
        const series = json(x[x.length - 1]?.series, []);
        const w = WINDOW_MS[window] ?? WINDOW_MS["7d"];
        const hist = primary.filter(
          (s) => new Date(s.captured_at).getTime() >= new Date(latest.captured_at).getTime() - w,
        );
        const spark =
          hist.length >= 3
            ? hist.slice(-12).map((s) => s.volume)
            : series.length >= 2
              ? series.map((b) => b.count)
              : hist.map((s) => s.volume);
        const momentum = momentumOf(primary, window, series);
        return {
          term,
          label: term,
          platforms: [
            ...(ig.length ? ["instagram"] : []),
            ...(x.length ? ["x"] : []),
            ...BD_TREND_PLATFORMS.filter((p) => bdSnaps[p].length),
          ],
          sources: [
            ...(ig.length ? ["Instagram"] : []),
            ...(x.length ? ["X"] : []),
            ...(bdAll.length ? ["Bright Data"] : []),
          ],
          volumeValue: latest.volume,
          volumeKind: latest.volume_kind,
          volume:
            latest.volume_kind === "posts"
              ? `${compact(latest.volume)} posts`
              : `${compact(latest.volume)} eng.`,
          momentum,
          hot: momentum != null && momentum >= 100,
          series: spark,
          updatedAt: [
            x[x.length - 1]?.captured_at,
            ig[ig.length - 1]?.captured_at,
            ...bdAll.map((b) => b.captured_at),
          ]
            .filter(Boolean)
            .sort()
            .pop(),
        };
      })
      .filter(Boolean)
      .sort((a, b) => (b.momentum ?? -1e9) - (a.momentum ?? -1e9) || b.volumeValue - a.volumeValue);
    const n = nowMs();
    const postRows = db
      .prepare(
        "SELECT * FROM trend_posts WHERE topic_id = ? ORDER BY (COALESCE(likes,0) + COALESCE(comments,0)) DESC LIMIT 60",
      )
      .all(t.id);
    const outPosts = postRows.map((p) => ({
      id: p.id,
      term: p.term,
      platform: p.platform,
      source: p.source,
      author: p.author_name ?? `${PLATFORM_LABEL[p.platform] ?? p.platform} post`,
      sourceLabel: SOURCE_LABEL[p.source] ?? p.source,
      handle: p.author_handle
        ? `@${p.author_handle}`
        : p.platform === "instagram"
          ? `#${igDiscover.normalizeHashtag(p.term)}`
          : "",
      ago: ago(p.posted_at, n),
      text: p.text ?? "",
      stats: [compact(p.views), compact(p.likes), compact(p.comments)],
      mediaUrl: p.media_url,
      isVideo: Boolean(p.is_video),
      url: p.url,
    }));
    let reason = null;
    if (!live.length)
      reason = srcs.some((s) => s.built && s.available)
        ? "Every source is off for this topic. Turn on Instagram hashtags, X search or Bright Data."
        : "Trends need a data source: connect Instagram through Meta (free hashtag search) or connect X (billed, opt-in per topic).";
    else if (!trends.length)
      reason = t.last_error
        ? `Last refresh had problems: ${t.last_error}`
        : publicTopic(t).brightDataRunsActive
          ? "Bright Data is collecting posts in the background; they appear here when the run finishes (usually a few minutes)."
          : "No data yet. Click Refresh now, or wait for the next scheduled refresh.";
    return {
      ...base,
      configured: live.length > 0,
      reason,
      trends,
      posts: outPosts,
      ideas: listIdeas(ws, t.id),
    };
  }

  // ---------- ideas ----------
  const publicIdea = (r) => ({
    id: r.id,
    topicId: r.topic_id,
    term: r.term,
    format: r.format,
    title: r.title,
    hook: r.hook,
    content: r.content,
    platforms: json(r.platforms, []),
    origin: r.origin,
    postId: r.post_id,
    createdAt: r.created_at,
  });
  const listIdeas = (ws, topicId) =>
    db
      .prepare(
        `SELECT * FROM trend_ideas WHERE workspace_id = ? ${topicId ? "AND topic_id = ?" : ""} ORDER BY id DESC LIMIT 20`,
      )
      .all(...(topicId ? [ws, topicId] : [ws]))
      .map(publicIdea);

  const PLATFORMS = ["x", "instagram", "facebook", "linkedin", "tiktok", "reddit"];
  function insertIdea(ws, topicId, idea, origin) {
    const platforms = (Array.isArray(idea.platforms) ? idea.platforms : []).filter((p) =>
      PLATFORMS.includes(p),
    );
    const r = db
      .prepare(
        "INSERT INTO trend_ideas (workspace_id, topic_id, term, format, title, hook, content, platforms, origin, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        ws,
        topicId ?? null,
        idea.term ?? null,
        idea.format ? String(idea.format).slice(0, 80) : null,
        String(idea.title ?? "").slice(0, 200) || String(idea.content).slice(0, 80),
        idea.hook ? String(idea.hook).slice(0, 600) : null,
        String(idea.content).slice(0, 10000),
        JSON.stringify(platforms),
        origin,
        iso(),
      );
    return publicIdea(db.prepare("SELECT * FROM trend_ideas WHERE id = ?").get(r.lastInsertRowid));
  }

  function addIdea(ws, body, principal) {
    const t = body.topic != null ? findTopic(ws, "trend", body.topic) : null;
    if (body.topic != null && !t) throw notFound(`Topic “${body.topic}” not found`);
    const idea = insertIdea(ws, t?.id, body, principal.role === "agent" ? "agent" : "owner");
    audit({
      actor: principal.actor,
      workspaceId: ws,
      action: "trend.idea.create",
      detail: { id: idea.id },
    });
    return idea;
  }

  const ensureAi = () => {
    if (!ai.client?.status().enabled)
      throw new HttpError(
        409,
        "ai_disabled",
        "In-app AI is off. Turn it on in Settings → AI, or have an agent add ideas via MCP.",
      );
  };
  const ask = async (system, user, maxTokens) => {
    ensureAi();
    const out = String(
      await ai.client.complete({ system, messages: [{ role: "user", content: user }], maxTokens }),
    );
    try {
      return extractJson(out);
    } catch {
      throw new HttpError(
        502,
        "ai_bad_output",
        "The AI reply could not be read as JSON. Try again.",
      );
    }
  };

  /** Owner only (in-app AI). Ideas are stored; sending one to Kanban is a separate step. */
  async function generateIdeas(ws, { topic: name, count = 3 }, principal) {
    ensureAi();
    const t = findTopic(ws, "trend", name);
    if (!t) throw notFound("Add a topic first.");
    const tr = getTrends(ws, { topic: t.id, window: "7d" });
    const platforms = [...new Set(connected(ws).map((a) => a.platform))];
    const context = [
      ...tr.trends
        .slice(0, 5)
        .map((x) => `- ${x.label}: ${x.volume}, momentum ${x.momentum ?? "n/a"}%`),
      ...tr.posts.slice(0, 6).map((p) => `- top ${p.platform} post: ${p.text.slice(0, 160)}`),
    ].join("\n");
    const parsed = await ask(
      `You suggest social media content ideas in the brand's own voice. Reply with JSON only: [{"format":"e.g. Instagram carousel","title":"short","hook":"one or two sentences","content":"full post text","platforms":[...],"term":"which trend"}]. Use only these platforms: ${platforms.join(", ") || "x, instagram"}.`,
      `Topic: “${t.name}”. Give ${count} ideas based on what is trending now:\n${context || "(no trend data yet; use general knowledge of the topic)"}`,
      1500,
    );
    const ideas = (Array.isArray(parsed) ? parsed : [])
      .filter((i) => i?.content)
      .slice(0, count)
      .map((i) => insertIdea(ws, t.id, i, "ai"));
    audit({
      actor: principal.actor,
      workspaceId: ws,
      action: "ai.trend_ideas",
      detail: { topicId: t.id, created: ideas.length },
    });
    return { ideas };
  }

  /** Create a 'suggested' post (Publishing › AI Suggested) from an idea. Idempotent. */
  function sendIdea(ideaId, principal, { campaignIds } = {}) {
    const r = db.prepare("SELECT * FROM trend_ideas WHERE id = ?").get(ideaId);
    if (!r) throw notFound(`Idea ${ideaId} not found`);
    if (r.post_id) {
      const existing = safePost(r.post_id);
      if (existing)
        return {
          idea: publicIdea(r),
          post: campaignIds ? addCampaigns(existing, campaignIds, principal) : existing,
        };
    }
    const accounts = connected(r.workspace_id);
    const variants = json(r.platforms, [])
      .map((p) => accounts.find((a) => a.platform === p))
      .filter(Boolean)
      .map((a) => ({ accountId: a.id }));
    const post = posts.createDraft(
      { content: r.content, variants, status: "suggested", campaignIds },
      { ...principal, workspaceId: r.workspace_id },
      r.workspace_id,
    );
    db.prepare("UPDATE trend_ideas SET post_id = ? WHERE id = ?").run(post.id, ideaId);
    return { idea: publicIdea({ ...r, post_id: post.id }), post };
  }

  // ---------- influencers ----------
  function upsertInfluencer(ws, platform, p, source) {
    const handle = String(p.handle).replace(/^@/, "");
    const at = iso();
    const ex = db
      .prepare(
        "SELECT id FROM influencers WHERE workspace_id = ? AND platform = ? AND lower(handle) = lower(?)",
      )
      .get(ws, platform, handle);
    if (ex) {
      db.prepare(
        `UPDATE influencers SET name = COALESCE(?, name), external_id = COALESCE(?, external_id), bio = COALESCE(?, bio),
          location = COALESCE(?, location), url = COALESCE(?, url), followers = COALESCE(?, followers),
          media_count = COALESCE(?, media_count), refreshed_at = ? WHERE id = ?`,
      ).run(
        p.name ?? null,
        p.externalId ?? null,
        p.bio ?? null,
        p.location ?? null,
        p.url ?? null,
        p.followers ?? null,
        p.postCount ?? null,
        at,
        ex.id,
      );
      return ex.id;
    }
    return Number(
      db
        .prepare(
          `INSERT INTO influencers (name, handles, followers, source, workspace_id, platform, handle, external_id, bio, location, url, media_count, refreshed_at, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          p.name ?? handle,
          JSON.stringify({ [platform]: handle }),
          p.followers ?? null,
          source,
          ws,
          platform,
          handle,
          p.externalId ?? null,
          p.bio ?? null,
          p.location ?? null,
          p.url ?? null,
          p.postCount ?? null,
          at,
          at,
        ).lastInsertRowid,
    );
  }
  const linkSubject = (infId, topicId, source) =>
    topicId &&
    db
      .prepare(
        "INSERT OR IGNORE INTO influencer_subjects (influencer_id, topic_id, source, found_at) VALUES (?,?,?,?)",
      )
      .run(infId, topicId, source, iso());
  function storeInfluencerPosts(infId, list) {
    const at = iso();
    const st =
      db.prepare(`INSERT INTO influencer_posts (influencer_id, external_id, text, url, media_url, is_video, views, likes, comments, posted_at, captured_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(influencer_id, external_id) DO UPDATE SET views = excluded.views,
      likes = excluded.likes, comments = excluded.comments, media_url = excluded.media_url, captured_at = excluded.captured_at`);
    for (const p of list)
      st.run(
        infId,
        p.externalId,
        p.text ?? "",
        p.url ?? null,
        p.mediaUrl ?? null,
        p.isVideo ? 1 : 0,
        p.views ?? null,
        p.likes ?? null,
        p.comments ?? null,
        p.postedAt ?? null,
        at,
      );
    // eng_rate cache (avg likes+comments per post / followers)
    const inf = db.prepare("SELECT followers FROM influencers WHERE id = ?").get(infId);
    const m = db
      .prepare(
        "SELECT AVG(COALESCE(likes,0) + COALESCE(comments,0)) AS e FROM influencer_posts WHERE influencer_id = ?",
      )
      .get(infId);
    if (inf?.followers)
      db.prepare("UPDATE influencers SET eng_rate = ? WHERE id = ?").run(
        (m.e / inf.followers) * 100,
        infId,
      );
  }

  async function refreshIgCreator(ac, inf) {
    const r = await igDiscover.businessDiscovery(ac, inf.handle);
    if (!r)
      throw new ProviderError(
        `@${inf.handle} was not found (or is not a Business/Creator account).`,
        { provider: "instagram", kind: "not_found" },
      );
    upsertInfluencer(inf.workspace_id, "instagram", r, "ig_business_discovery");
    storeInfluencerPosts(inf.id, r.posts);
  }

  const subjectXEnabled = (infId) =>
    db
      .prepare(
        "SELECT 1 FROM influencer_subjects s JOIN topics t ON t.id = s.topic_id WHERE s.influencer_id = ? AND t.x_enabled = 1",
      )
      .get(infId) != null;
  const agentXGuard = (principal, allowed) => {
    if (principal.role === "agent" && !allowed)
      throw new HttpError(
        403,
        "owner_only",
        "X lookups are billed. Turn on X for this subject in Unified Social first; then agents can look up X creators for it.",
      );
  };

  // ---------- Bright Data creators ----------
  /** Trigger a Bright Data run for a tracked TikTok / LinkedIn / Facebook creator. */
  async function startCreatorRun(inf, actor) {
    const run = await brightdata.start({
      ws: inf.workspace_id,
      kind: "creator",
      platform: inf.platform,
      influencerId: inf.id,
      url: inf.url ?? bdP.profileUrl(inf.platform, inf.handle),
      actor,
    });
    db.prepare("UPDATE influencers SET last_bd_at = ? WHERE id = ?").run(iso(), inf.id);
    return run;
  }
  const subjectBdEnabled = (infId) =>
    db
      .prepare(
        "SELECT 1 FROM influencer_subjects s JOIN topics t ON t.id = s.topic_id WHERE s.influencer_id = ? AND t.bd_enabled = 1",
      )
      .get(infId) != null;

  /** Owner only (route): daily Bright Data refresh for one creator (billed per record). */
  function setInfluencerBd(id, enabled, principal) {
    const inf = db.prepare("SELECT * FROM influencers WHERE id = ?").get(id);
    if (!inf) throw notFound(`Influencer ${id} not found`);
    if (enabled && !BD_CREATOR_PLATFORMS.includes(inf.platform))
      throw badRequest("Daily Bright Data refresh is for TikTok, LinkedIn and Facebook creators.");
    if (enabled && !brightdata?.ready(inf.platform))
      throw badRequest(
        `Turn on Bright Data and ${PLATFORM_LABEL[inf.platform]} in Settings → Bright Data first.`,
      );
    db.prepare("UPDATE influencers SET bd_enabled = ? WHERE id = ?").run(enabled ? 1 : 0, id);
    audit({
      actor: principal.actor,
      workspaceId: inf.workspace_id,
      action: "influencer.brightdata",
      resource: `influencer:${id}`,
      detail: { enabled },
    });
    return getInfluencer(id);
  }

  /** Estimate for tracking one creator through Bright Data (shown before the owner confirms). */
  function creatorEstimate(platform) {
    if (!brightdata || !BD_CREATOR_PLATFORMS.includes(platform)) return null;
    const c = brightdata.settings();
    const records = brightdata.recordsFor("creator");
    return {
      platform,
      available: brightdata.ready(platform),
      records,
      perRunUsd: round(records * c.pricePerRecordUsd),
      dailyMonthlyUsd: round(
        records * c.pricePerRecordUsd * Math.ceil((30 * 24) / Math.max(1, c.refreshHours)),
      ),
      refreshHours: c.refreshHours,
      warning: WARN_PLATFORMS[platform] ?? null,
      basis: `Up to ${records} recent public posts (with profile data) at $${c.pricePerRecordUsd} per record. Bright Data bills every delivered record.`,
    };
  }

  /**
   * Records from a finished Bright Data run -> trend posts / snapshots or creators. Called by
   * services/brightdata.js from the background job.
   */
  function ingestBrightData(run, records) {
    const list = records.map((r) => bdP.normalizeRecord(run.platform, r)).filter(Boolean);
    const errors = records.length - list.length;
    const at = iso();
    const topic = run.topic_id ? topicRow(run.topic_id) : null;
    db.transaction(() => {
      if (run.kind === "trend" && topic) {
        const volume = list.reduce((n, p) => n + (p.likes ?? 0) + (p.comments ?? 0), 0);
        const term =
          termsOf(topic, cfg().maxTerms).find(
            (t) => t.replace(/^#/, "").toLowerCase() === String(run.term).toLowerCase(),
          ) ?? run.term;
        snapIns().run(
          topic.workspace_id,
          topic.id,
          term,
          `bd_${run.platform}`,
          volume,
          "engagement",
          null,
          at,
        );
        const up = postUpsert();
        for (const p of list)
          up.run({
            ws: topic.workspace_id,
            topic: topic.id,
            term,
            source: "brightdata",
            platform: run.platform,
            externalId: p.externalId,
            authorName: p.author?.name ?? null,
            authorHandle: p.author?.handle ?? null,
            authorId: p.author?.externalId ?? null,
            authorFollowers: p.author?.followers ?? null,
            text: p.text,
            url: p.url,
            // TikTok media links are session-bound and Instagram's expire, so only TikTok's
            // preview image is kept; the post link is the durable reference.
            mediaUrl: p.mediaUrl,
            isVideo: p.isVideo ? 1 : 0,
            views: p.views,
            likes: p.likes,
            comments: p.comments,
            postedAt: p.postedAt,
            at,
          });
      } else if (run.kind === "creator_search" && topic) {
        for (const p of list) {
          if (!p.author?.handle) continue;
          const infId = upsertInfluencer(topic.workspace_id, run.platform, p.author, "brightdata");
          linkSubject(infId, topic.id, "brightdata");
          storeInfluencerPosts(infId, [p]);
        }
      } else if (run.kind === "creator" && run.influencer_id) {
        const inf = db.prepare("SELECT * FROM influencers WHERE id = ?").get(run.influencer_id);
        if (!inf) return;
        const author = list.find((p) => p.author)?.author;
        if (author)
          upsertInfluencer(
            inf.workspace_id,
            inf.platform,
            { ...author, handle: inf.handle, url: author.url ?? inf.url },
            "brightdata",
          );
        storeInfluencerPosts(inf.id, list);
        db.prepare("UPDATE influencers SET refreshed_at = ? WHERE id = ?").run(at, inf.id);
      }
    })();
    if (topic && run.kind !== "creator")
      db.prepare(
        "UPDATE topics SET last_error = NULL WHERE id = ? AND last_error LIKE 'Bright Data%'",
      ).run(topic.id);
    return {
      stored: list.length,
      errors: errors ? `${errors} error record(s) from Bright Data` : null,
    };
  }

  /**
   * Track a creator. Instagram: free Business Discovery by @username. X: billed lookup.
   * TikTok / LinkedIn / Facebook: Bright Data (opt-in, billed) by @username or public profile URL;
   * the profile and posts arrive when the background run finishes.
   */
  async function addInfluencer(ws, { platform, handle, subject }, principal) {
    const t = subject != null ? findTopic(ws, "influencer", subject) : null;
    if (subject != null && !t) throw notFound(`Subject “${subject}” not found`);
    if (BD_CREATOR_PLATFORMS.includes(platform) && brightdata?.ready(platform))
      return addBdInfluencer(ws, { platform, handle, t }, principal);
    if (UNSUPPORTED_PLATFORMS[platform]) throw badRequest(UNSUPPORTED_PLATFORMS[platform]);
    let id;
    if (platform === "instagram") {
      const acc = igAccount(ws);
      if (!acc)
        throw badRequest(
          igLoginOnly(ws)
            ? igDiscover.FACEBOOK_LOGIN_ONLY
            : "Connect an Instagram professional account through Meta (Facebook Login) to look up Instagram creators.",
        );
      const r = await igDiscover.businessDiscovery(connections.accountContext(acc.id), handle);
      if (!r)
        throw notFound(
          `@${handle} was not found on Instagram (Business Discovery only sees Business and Creator accounts).`,
        );
      id = upsertInfluencer(ws, "instagram", r, "ig_business_discovery");
      storeInfluencerPosts(id, r.posts);
      linkSubject(id, t?.id, "ig_business_discovery");
    } else if (platform === "x") {
      const acc = xAccount(ws);
      if (!acc) throw badRequest("Connect X to look up X creators (billed per lookup).");
      const existing = db
        .prepare(
          "SELECT id FROM influencers WHERE workspace_id = ? AND platform = 'x' AND lower(handle) = lower(?)",
        )
        .get(ws, String(handle).replace(/^@/, ""));
      if (existing) id = existing.id;
      else {
        agentXGuard(principal, Boolean(t?.x_enabled));
        const r = await xDiscover.lookupCreator(connections.accountContext(acc.id), handle);
        if (!r) throw notFound(`@${handle} was not found on X.`);
        id = upsertInfluencer(ws, "x", r, "x_user_lookup");
        storeInfluencerPosts(id, r.posts);
      }
      linkSubject(id, t?.id, "x_user_lookup");
    } else throw badRequest(`Unknown platform ${platform}`);
    db.prepare("UPDATE influencers SET tracked = 1 WHERE id = ?").run(id);
    audit({
      actor: principal.actor,
      workspaceId: ws,
      action: "influencer.track",
      detail: { id, platform },
    });
    return getInfluencer(id);
  }

  async function addBdInfluencer(ws, { platform, handle, t }, principal) {
    agentBdGuard(principal, Boolean(t?.bd_enabled), "this subject");
    let url;
    try {
      url = bdP.profileUrl(platform, handle);
    } catch (err) {
      throw badRequest(err.message);
    }
    const h = bdP.handleFromUrl(platform, url);
    if (!h) throw badRequest("Couldn't read a username from that profile link.");
    const existing = db
      .prepare(
        "SELECT * FROM influencers WHERE workspace_id = ? AND platform = ? AND lower(handle) = lower(?)",
      )
      .get(ws, platform, h);
    const id = existing?.id ?? upsertInfluencer(ws, platform, { handle: h, url }, "brightdata");
    if (!existing) db.prepare("UPDATE influencers SET refreshed_at = NULL WHERE id = ?").run(id);
    linkSubject(id, t?.id, "brightdata");
    db.prepare("UPDATE influencers SET tracked = 1 WHERE id = ?").run(id);
    let run = null;
    const fresh = db.prepare("SELECT * FROM influencers WHERE id = ?").get(id);
    if (!existing || !existing.last_bd_at) run = await startCreatorRun(fresh, principal.actor);
    audit({
      actor: principal.actor,
      workspaceId: ws,
      action: "influencer.track",
      detail: { id, platform, source: "brightdata", runId: run?.id ?? null },
    });
    return { ...getInfluencer(id), run };
  }

  async function refreshInfluencer(id, principal) {
    const inf = db.prepare("SELECT * FROM influencers WHERE id = ?").get(id);
    if (!inf) throw notFound(`Influencer ${id} not found`);
    if (BD_CREATOR_PLATFORMS.includes(inf.platform)) {
      if (!brightdata?.ready(inf.platform))
        throw badRequest(
          `Turn on Bright Data and ${PLATFORM_LABEL[inf.platform]} in Settings → Bright Data to refresh this creator.`,
        );
      agentBdGuard(principal, Boolean(inf.bd_enabled) || subjectBdEnabled(id), "this creator");
      const hours = brightdata.settings().refreshHours;
      if (inf.last_bd_at && nowMs() - new Date(inf.last_bd_at).getTime() < hours * 3600_000)
        return {
          ...getInfluencer(id),
          run: null,
          skipped: `Bright Data refreshes a creator at most every ${hours}h (last run ${ago(inf.last_bd_at, nowMs())} ago).`,
        };
      const run = await startCreatorRun(inf, principal.actor);
      return { ...getInfluencer(id), run };
    }
    if (inf.platform === "instagram") {
      const acc = igAccount(inf.workspace_id);
      if (!acc) throw badRequest("Connect Instagram through Meta (Facebook Login) first.");
      await refreshIgCreator(connections.accountContext(acc.id), inf);
    } else if (inf.platform === "x") {
      const acc = xAccount(inf.workspace_id);
      if (!acc) throw badRequest("Connect X first.");
      agentXGuard(principal, subjectXEnabled(id));
      const ac = connections.accountContext(acc.id);
      const list = inf.external_id
        ? await xDiscover.creatorPosts(ac, inf.external_id, {
            user: { id: inf.external_id, username: inf.handle, name: inf.name },
          })
        : ((await xDiscover.lookupCreator(ac, inf.handle))?.posts ?? []);
      storeInfluencerPosts(id, list);
      db.prepare("UPDATE influencers SET refreshed_at = ? WHERE id = ?").run(iso(), id);
    } else throw badRequest("This creator can't be refreshed.");
    return getInfluencer(id);
  }

  function setTracked(id, tracked, principal) {
    const r = db
      .prepare("UPDATE influencers SET tracked = ? WHERE id = ?")
      .run(tracked ? 1 : 0, id);
    if (!r.changes) throw notFound(`Influencer ${id} not found`);
    audit({
      actor: principal.actor,
      action: tracked ? "influencer.track" : "influencer.untrack",
      resource: `influencer:${id}`,
    });
    return getInfluencer(id);
  }
  function deleteInfluencer(id, principal) {
    const ws = db.prepare("SELECT workspace_id FROM influencers WHERE id = ?").pluck().get(id);
    const r = db.prepare("DELETE FROM influencers WHERE id = ?").run(id);
    if (!r.changes) throw notFound(`Influencer ${id} not found`);
    audit({
      actor: principal.actor,
      workspaceId: ws,
      action: "influencer.delete",
      resource: `influencer:${id}`,
    });
    return { ok: true };
  }

  function metricsOf(inf, terms) {
    const ps = db
      .prepare(
        "SELECT * FROM influencer_posts WHERE influencer_id = ? ORDER BY posted_at DESC LIMIT 25",
      )
      .all(inf.id);
    const eng = ps.length
      ? ps.reduce((s, p) => s + (p.likes ?? 0) + (p.comments ?? 0), 0) / ps.length
      : null;
    const engRate = inf.followers && eng != null ? (eng / inf.followers) * 100 : null;
    const viewed = ps.filter((p) => p.views != null);
    const avgViews = viewed.length ? viewed.reduce((s, p) => s + p.views, 0) / viewed.length : null;
    return {
      posts: ps,
      engRate,
      avgViews,
      relevance: terms ? relevanceScore(ps, terms, engRate) : null,
      lastPostAt: ps[0]?.posted_at ?? null,
    };
  }
  function publicInfluencer(inf, terms) {
    const m = metricsOf(inf, terms);
    return {
      id: inf.id,
      name: inf.name ?? inf.handle,
      handle: `@${inf.handle}`,
      platform: inf.platform,
      followersValue: inf.followers,
      followers: compact(inf.followers),
      engRateValue: m.engRate,
      engRate: m.engRate == null ? "—" : `${(Math.round(m.engRate * 10) / 10).toFixed(1)}%`,
      relevance: m.relevance ?? 0,
      avgViews: compact(m.avgViews),
      location: inf.location ?? "",
      bio: inf.bio ?? "",
      url:
        inf.url ??
        (inf.platform === "x"
          ? `https://x.com/${inf.handle}`
          : inf.platform === "instagram"
            ? `https://www.instagram.com/${inf.handle}/`
            : bdP.profileUrl(inf.platform, inf.handle)),
      lastActive: ago(m.lastPostAt, nowMs()) || "—",
      tracked: Boolean(inf.tracked),
      source: inf.source,
      sourceLabel: SOURCE_LABEL[inf.source] ?? inf.source,
      bdEnabled: Boolean(inf.bd_enabled),
      refreshedAt: inf.refreshed_at,
      pending: Boolean(
        brightdata &&
        db
          .prepare(
            "SELECT 1 FROM brightdata_runs WHERE influencer_id = ? AND status IN ('queued','running')",
          )
          .get(inf.id),
      ),
    };
  }

  function listInfluencers(ws, { subject, platform, minFollowers, maxFollowers } = {}) {
    const subjects = listTopics("influencer", ws);
    const t = findTopic(ws, "influencer", subject);
    const srcs = influencerSources(ws, t);
    const terms = t ? termsOf(t, cfg().maxTerms) : null;
    const rows = t
      ? db
          .prepare(
            "SELECT i.* FROM influencers i JOIN influencer_subjects s ON s.influencer_id = i.id WHERE s.topic_id = ? AND i.workspace_id = ?",
          )
          .all(t.id, ws)
      : [];
    let list = rows.map((r) => publicInfluencer(r, terms));
    const total = list.length;
    if (platform) list = list.filter((i) => i.platform === platform);
    if (minFollowers != null) list = list.filter((i) => (i.followersValue ?? 0) >= minFollowers);
    if (maxFollowers != null) list = list.filter((i) => (i.followersValue ?? 0) <= maxFollowers);
    list.sort(
      (a, b) => b.relevance - a.relevance || (b.followersValue ?? 0) - (a.followersValue ?? 0),
    );
    const live = srcs.filter((s) => s.built && s.available);
    let reason = null;
    if (!live.length)
      reason =
        "Influencer discovery needs a source: connect Instagram through Meta (free lookups of creators you add by @username) or connect X (billed search, opt-in per subject).";
    else if (t && !total)
      reason = publicTopic(t).brightDataRunsActive
        ? "Bright Data is searching in the background; creators appear here when the run finishes."
        : t.x_enabled || t.bd_enabled
          ? t.last_error
            ? `Last search had problems: ${t.last_error}`
            : "No creators yet. Click Search now, or add a creator by @username or profile link."
          : "Add creators by @username (Instagram is free), or turn on X search for this subject to find creators automatically (billed).";
    return {
      example: false,
      configured: live.length > 0,
      reason,
      subjects,
      subject: t ? publicTopic(t) : null,
      totalMatches: total,
      influencers: list,
      recentPosts: [],
      why: t
        ? `Ranked by how many of their recent posts mention “${t.name}” or its keywords (70%) and their engagement rate (30%; 5% or more scores full marks). Engagement rate = average likes + comments per recent post ÷ followers.`
        : null,
      sources: srcs,
      // Owner switch for finding TikTok creators by keyword on this subject (Bright Data, billed).
      brightdata: t ? bdSource(t, ["tiktok"]) : null,
    };
  }

  function influencerSources(ws, t) {
    const ig = igAccount(ws);
    const x = xAccount(ws);
    return [
      {
        id: "ig_business_discovery",
        name: "Instagram Business Discovery",
        built: true,
        available: Boolean(ig),
        enabled: Boolean(ig),
        cost: "free",
        note: ig
          ? "Add Instagram Business or Creator accounts by @username; their public profile and recent posts are read for free."
          : igLoginOnly(ws)
            ? igDiscover.FACEBOOK_LOGIN_ONLY
            : "Connect Instagram through Meta (Facebook Login).",
      },
      {
        id: "x_search",
        name: "X search",
        built: true,
        available: Boolean(x),
        enabled: Boolean(x) && Boolean(t?.x_enabled),
        cost: t ? `≈ $${estimate(t).xPerRefreshUsd.toFixed(3)} per search` : "billed per post read",
        estimate: t ? estimate(t) : null,
        note: x
          ? "Finds people posting about this subject on X (billed; counts against your X spending cap)."
          : "Connect X to search for creators (billed).",
      },
      ...BD_CREATOR_PLATFORMS.map((id) => {
        const on = Boolean(brightdata?.ready(id));
        const est = creatorEstimate(id);
        return {
          id,
          name: PLATFORM_LABEL[id],
          via: "brightdata",
          built: Boolean(brightdata),
          available: on,
          enabled: on,
          cost:
            on && est ? `≈ $${est.perRunUsd.toFixed(3)} per creator refresh (Bright Data)` : null,
          estimate: est,
          warning: WARN_PLATFORMS[id] ?? null,
          note: on
            ? id === "tiktok"
              ? `Through Bright Data (billed): track TikTok creators by @username${t?.bd_enabled ? "; searching this subject also finds TikTok creators by keyword" : ""}.`
              : `Through Bright Data (billed): track public ${id === "facebook" ? "Facebook Pages" : "LinkedIn profiles"} by username or profile link.`
            : UNSUPPORTED_PLATFORMS[id],
        };
      }),
    ];
  }

  function getInfluencer(id) {
    const inf = db.prepare("SELECT * FROM influencers WHERE id = ?").get(id);
    if (!inf) throw notFound(`Influencer ${id} not found`);
    const subj = db
      .prepare(
        "SELECT t.* FROM influencer_subjects s JOIN topics t ON t.id = s.topic_id WHERE s.influencer_id = ? ORDER BY t.id",
      )
      .all(id);
    const terms = subj.flatMap((t) => termsOf(t, cfg().maxTerms));
    const pub = publicInfluencer(inf, terms.length ? terms : null);
    const n = nowMs();
    const sugg = db.prepare(
      "SELECT * FROM engagement_suggestions WHERE influencer_post_id = ? ORDER BY id DESC",
    );
    const recentPosts = db
      .prepare(
        "SELECT * FROM influencer_posts WHERE influencer_id = ? ORDER BY posted_at DESC LIMIT 6",
      )
      .all(id)
      .map((p) => ({
        id: p.id,
        externalId: p.external_id,
        ago: ago(p.posted_at, n),
        text: p.text ?? "",
        url: p.url,
        mediaUrl: p.media_url,
        isVideo: Boolean(p.is_video),
        stats: [compact(p.views), compact(p.likes), compact(p.comments)],
        suggestions: sugg.all(p.id).map(publicSuggestion),
      }));
    return {
      influencer: pub,
      subjects: subj.map((t) => ({ id: t.id, name: t.name })),
      recentPosts,
    };
  }

  // ---------- engagement replies (draft only) ----------
  const publicSuggestion = (s) => ({
    id: s.id,
    postId: s.influencer_post_id,
    text: s.text,
    origin: s.origin,
    draftPostId: s.post_id,
    createdAt: s.created_at,
  });
  const postOwner = (postId) =>
    db
      .prepare(
        "SELECT p.*, i.workspace_id, i.platform, i.handle, i.name FROM influencer_posts p JOIN influencers i ON i.id = p.influencer_id WHERE p.id = ?",
      )
      .get(postId);

  function addSuggestion(postId, text, principal) {
    const p = postOwner(postId);
    if (!p) throw notFound(`Post ${postId} not found`);
    const r = db
      .prepare(
        "INSERT INTO engagement_suggestions (influencer_post_id, text, origin, created_at) VALUES (?,?,?,?)",
      )
      .run(
        postId,
        String(text).slice(0, 5000),
        principal.role === "agent" ? "agent" : principal.actor === "ai" ? "ai" : "owner",
        iso(),
      );
    audit({
      actor: principal.actor,
      workspaceId: p.workspace_id,
      action: "engagement.suggest",
      detail: { postId },
    });
    return publicSuggestion(
      db.prepare("SELECT * FROM engagement_suggestions WHERE id = ?").get(r.lastInsertRowid),
    );
  }

  /** Owner only (in-app AI): one suggested reply for each of the creator's latest posts. */
  async function suggestReplies(id, { tone = "Friendly", max = 3 } = {}, principal) {
    ensureAi();
    const data = getInfluencer(id);
    const targets = data.recentPosts.slice(0, max);
    if (!targets.length) throw badRequest("No recent posts for this creator yet. Refresh first.");
    const parsed = await ask(
      `You write short, genuine replies that a brand could leave on a creator's post, in the brand's own voice (${tone}). No hashtags spam, no links, never pushy. Reply with JSON only: [{"postId":number,"text":"reply"}].`,
      `Creator ${data.influencer.handle} on ${data.influencer.platform}. Posts:\n${targets.map((p) => `postId ${p.id}: ${p.text.slice(0, 300)}`).join("\n")}`,
      900,
    );
    const ids = new Set(targets.map((p) => p.id));
    const created = (Array.isArray(parsed) ? parsed : [])
      .filter((s) => ids.has(Number(s?.postId)) && s.text)
      .map((s) => addSuggestion(Number(s.postId), s.text, { ...principal, actor: "ai" }));
    return { suggestions: created };
  }

  /**
   * "Queue reply": save the reply as a draft post in Publishing for the matching account. Nothing
   * is sent. Unified Social cannot post replies on other people's posts, so the draft keeps the
   * link to the original post; the owner replies from the platform.
   */
  /** Add campaigns to an existing post (keeps the ones it already has). */
  function addCampaigns(post, ids, principal) {
    const keep = (post.campaigns ?? []).map((c) => c.id);
    return posts.setCampaigns(post.id, [...new Set([...keep, ...ids])], principal);
  }

  function queueSuggestion(id, { text, campaignIds } = {}, principal) {
    const s = db.prepare("SELECT * FROM engagement_suggestions WHERE id = ?").get(id);
    if (!s) throw notFound(`Suggestion ${id} not found`);
    const p = postOwner(s.influencer_post_id);
    if (text)
      db.prepare("UPDATE engagement_suggestions SET text = ? WHERE id = ?").run(
        String(text).slice(0, 5000),
        id,
      );
    const body = text ?? s.text;
    if (s.post_id) {
      const existing = safePost(s.post_id);
      if (existing)
        return {
          suggestion: publicSuggestion({ ...s, text: body }),
          post: campaignIds ? addCampaigns(existing, campaignIds, principal) : existing,
        };
    }
    const acc = connected(p.workspace_id).find((a) => a.platform === p.platform);
    const post = posts.createDraft(
      {
        content: body,
        variants: acc ? [{ accountId: acc.id }] : [],
        status: "draft",
        campaignIds,
      },
      { ...principal, workspaceId: p.workspace_id },
      p.workspace_id,
    );
    db.prepare("UPDATE engagement_suggestions SET post_id = ? WHERE id = ?").run(post.id, id);
    audit({
      actor: principal.actor,
      workspaceId: p.workspace_id,
      action: "engagement.queue",
      resource: `post:${post.id}`,
      detail: { suggestionId: id, replyTo: p.url },
    });
    return {
      suggestion: publicSuggestion({ ...s, text: body, post_id: post.id }),
      post,
      replyTo: p.url,
    };
  }

  return {
    sources,
    estimate,
    listTopics,
    findTopic,
    createTopic,
    updateTopic,
    refreshTopic,
    refreshDue,
    hasDueWork,
    getTrends,
    listIdeas,
    addIdea,
    generateIdeas,
    sendIdea,
    listInfluencers,
    getInfluencer,
    addInfluencer,
    refreshInfluencer,
    setInfluencerBd,
    creatorEstimate,
    ingestBrightData,
    setTracked,
    deleteInfluencer,
    addSuggestion,
    suggestReplies,
    queueSuggestion,
  };
}
const round = (n) => Math.round(n * 10000) / 10000;
