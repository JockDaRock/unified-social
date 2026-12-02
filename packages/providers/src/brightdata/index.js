import { ProviderError } from "../lib/http.js";

/**
 * Bright Data Web Scraper API (pre-built scrapers), used as an opt-in, paid, third-party source
 * for public data on platforms without an official search path. Checked 2026-10-23
 * (docs/PLATFORM-NOTES.md, "Bright Data"):
 *  - Auth: `Authorization: Bearer <API key>` on every request (https://docs.brightdata.com/api-reference/authentication).
 *    The Scraper API needs no zone.
 *  - Async flow: POST /datasets/v3/trigger?dataset_id=…[&type=discover_new&discover_by=…]
 *    body {input:[…], limit_per_input} -> {snapshot_id}; GET /datasets/v3/progress/{id} ->
 *    status starting|running|ready|failed|canceled; GET /datasets/v3/snapshot/{id}?format=json
 *    -> JSON array (HTTP 202 while not ready).
 *    https://docs.brightdata.com/products/scrapers/scrapers-library/async-requests
 *  - Billing: per delivered record; "records that fail because the input was incorrect are still
 *    billed". Pay as you go $1.50 per 1,000 records (https://brightdata.com/pricing/web-scraper).
 *  - Limits: 5,000 running jobs; 25 HTTP 429s within 5 minutes blocks the IP, so a 429 is never
 *    retried at once (https://docs.brightdata.com/products/scrapers/limits).
 *  - Dataset IDs come from https://docs.brightdata.com/scrapers.json (never guessed). They are
 *    configurable because Bright Data may add or retire scrapers.
 */
export const BD_API = "https://api.brightdata.com/datasets/v3";
export const PAYG_PRICE_PER_RECORD_USD = 0.0015;

/** Default scrapers (dataset IDs from scrapers.json, 2026-10-23). */
export const DEFAULT_DATASETS = {
  tiktokPosts: "gd_lu702nij2f790tmv9h", // TikTok - Posts: discover_by_keyword, discover_by_profile_url
  redditPosts: "gd_lvz8ah06191smkebj4", // Reddit- Posts: discover_by_keyword
  linkedinPosts: "gd_lyy3tktm25m4avu764", // LinkedIn posts: discover_by_profile_url
  facebookPagePosts: "gd_lkaxegm826bjpoo9m5", // Facebook - Pages Posts by Profile URL: collect_by_url
};

export const BD_PLATFORMS = ["tiktok", "reddit", "linkedin", "facebook"];
export const PLATFORM_NAMES = {
  tiktok: "TikTok",
  reddit: "Reddit",
  linkedin: "LinkedIn",
  facebook: "Facebook",
};

export function classifyBdError(status, data, headers) {
  const detail =
    (typeof data?.error === "string" && data.error) ||
    data?.message ||
    data?.raw ||
    `HTTP ${status}`;
  const message = `Bright Data: ${String(detail).slice(0, 300)}`;
  if (status === 401) return { kind: "auth", message };
  if (status === 402) return { kind: "quota", message: `${message} (add funds in Bright Data)` };
  if (status === 403) return { kind: "permission", message };
  if (status === 404) return { kind: "not_found", message };
  if (status === 429) {
    const ra = Number(headers?.get?.("retry-after"));
    return {
      kind: "rate_limit",
      message: `${message}. Bright Data blocks an IP after 25 rate-limit errors in 5 minutes, so Unified Social waits before trying again.`,
      retryAfterSec: Number.isFinite(ra) && ra > 0 ? ra : 60,
    };
  }
  if (status >= 500) return { kind: "server", message };
  return { kind: "invalid", message };
}

/**
 * @param {{ http: any, apiKey: string }} opts
 */
export function createBrightDataClient({ http, apiKey }) {
  if (!apiKey)
    throw new ProviderError("Bright Data: add your API key in Settings → Bright Data.", {
      provider: "brightdata",
      kind: "auth",
    });
  const call = (operation, req) =>
    http.request({
      provider: "brightdata",
      operation,
      classify: classifyBdError,
      headers: { authorization: `Bearer ${apiKey}` },
      ...req,
    });

  return {
    /**
     * "Test connection": lists at most one past snapshot for a dataset
     * (GET /datasets/v3/snapshots, https://docs.brightdata.com/api-reference/scrapers/management-apis/get-snapshots).
     * It starts no collection, so it delivers no records.
     */
    async test(datasetId) {
      const { data } = await call("test", {
        url: `${BD_API}/snapshots`,
        query: { dataset_id: datasetId, limit: 1 },
      });
      return { ok: true, snapshots: Array.isArray(data) ? data.length : 0 };
    },
    /** Start an async collection. Returns the snapshot id; never waits for data. */
    async trigger({ datasetId, inputs, discoverBy, limitPerInput }) {
      const { data } = await call("trigger", {
        method: "POST",
        url: `${BD_API}/trigger`,
        query: {
          dataset_id: datasetId,
          include_errors: "true",
          ...(discoverBy ? { type: "discover_new", discover_by: discoverBy } : {}),
        },
        json: { input: inputs, ...(limitPerInput ? { limit_per_input: limitPerInput } : {}) },
      });
      if (!data?.snapshot_id)
        throw new ProviderError("Bright Data: the trigger response had no snapshot_id.", {
          provider: "brightdata",
          kind: "server",
        });
      return data.snapshot_id;
    },
    async progress(snapshotId) {
      const { data } = await call("progress", {
        url: `${BD_API}/progress/${encodeURIComponent(snapshotId)}`,
      });
      return { status: data?.status ?? "unknown", error: data?.error_message ?? null };
    },
    /** Records of a ready snapshot, or null while Bright Data still answers 202. */
    async download(snapshotId) {
      const { status, data } = await call("snapshot", {
        url: `${BD_API}/snapshot/${encodeURIComponent(snapshotId)}`,
        query: { format: "json" },
      });
      if (status === 202) return null;
      return Array.isArray(data) ? data : data ? [data] : [];
    },
  };
}

// ---------- requests per platform ----------

/** "@user" / "user" / full URL -> canonical public profile URL for the platform. */
export function profileUrl(platform, handleOrUrl) {
  const raw = String(handleOrUrl ?? "").trim();
  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./, "").replace(/^m\./, "");
    const ok = {
      tiktok: ["tiktok.com"],
      linkedin: ["linkedin.com"],
      facebook: ["facebook.com", "fb.com"],
      reddit: ["reddit.com"],
    }[platform];
    if (!ok?.includes(host))
      throw new ProviderError(`That link isn't a ${PLATFORM_NAMES[platform]} profile.`, {
        provider: "brightdata",
        kind: "invalid",
      });
    return `https://www.${host}${u.pathname.replace(/\/+$/, "")}${platform === "linkedin" ? "/" : ""}`;
  }
  const h = raw.replace(/^@/, "");
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(h))
    throw new ProviderError(`“${raw}” isn't a valid ${PLATFORM_NAMES[platform]} username.`, {
      provider: "brightdata",
      kind: "invalid",
    });
  if (platform === "tiktok") return `https://www.tiktok.com/@${h}`;
  if (platform === "linkedin") return `https://www.linkedin.com/in/${h}/`;
  if (platform === "facebook") return `https://www.facebook.com/${h}`;
  return `https://www.reddit.com/user/${h}/`;
}

/** Handle shown in the UI for a profile URL. */
export function handleFromUrl(platform, url) {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    if (platform === "tiktok")
      return (parts.find((p) => p.startsWith("@")) ?? parts[0] ?? "").replace(/^@/, "");
    if (platform === "linkedin") return parts[1] ?? parts[0] ?? "";
    if (platform === "reddit") return parts[1] ?? parts[0] ?? "";
    return parts[0] === "profile.php"
      ? (new URL(url).searchParams.get("id") ?? "")
      : (parts[0] ?? "");
  } catch {
    return "";
  }
}

/**
 * The trigger for one job. `kind` is "keyword" (Trends / creator search) or "profile" (a tracked
 * creator). Input field names are the ones scrapers.json lists for each collection method.
 */
export function requestFor(platform, kind, { term, url, records, datasets = DEFAULT_DATASETS }) {
  const n = Math.max(1, Math.min(100, Math.floor(records)));
  if (kind === "keyword") {
    if (platform === "tiktok")
      return {
        datasetId: datasets.tiktokPosts,
        discoverBy: "keyword",
        inputs: [{ search_keyword: term, num_of_posts: n }],
        limitPerInput: n,
      };
    if (platform === "reddit")
      return {
        datasetId: datasets.redditPosts,
        discoverBy: "keyword",
        inputs: [{ keyword: term, date: "Past week", num_of_posts: n }],
        limitPerInput: n,
      };
  }
  if (kind === "profile") {
    if (platform === "tiktok")
      return {
        datasetId: datasets.tiktokPosts,
        discoverBy: "profile_url",
        inputs: [{ url, num_of_posts: n }],
        limitPerInput: n,
      };
    if (platform === "linkedin")
      return {
        datasetId: datasets.linkedinPosts,
        discoverBy: "profile_url",
        inputs: [{ url }],
        limitPerInput: n,
      };
    if (platform === "facebook")
      return {
        datasetId: datasets.facebookPagePosts,
        discoverBy: null, // collect_by_url with num_of_posts
        inputs: [{ url, num_of_posts: n, include_profile_data: true }],
        limitPerInput: null,
      };
  }
  throw new ProviderError(`Bright Data: ${kind} collection isn't offered for ${platform}.`, {
    provider: "brightdata",
    kind: "invalid",
  });
}

// ---------- record normalisation (output fields from scrapers.json) ----------

const num = (v) => {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};
const date = (v) => {
  if (v == null || v === "") return null;
  const d = typeof v === "number" ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const first = (a) =>
  Array.isArray(a) ? (typeof a[0] === "string" ? a[0] : (a[0]?.url ?? null)) : null;

/** Error records (include_errors=true) carry `error` / `error_code` instead of data. */
export const isErrorRecord = (r) => !r || typeof r !== "object" || Boolean(r.error || r.error_code);

export function normalizeRecord(platform, r) {
  if (isErrorRecord(r)) return null;
  if (platform === "tiktok") {
    return {
      externalId: String(r.post_id ?? r.url),
      text: r.description ?? "",
      url: r.url ?? null,
      mediaUrl: r.preview_image ?? null,
      isVideo: (r.post_type ?? "video") === "video",
      views: num(r.play_count),
      likes: num(r.digg_count),
      comments: num(r.comment_count),
      postedAt: date(r.create_time),
      author: r.profile_username
        ? {
            handle: String(r.profile_username).replace(/^@/, ""),
            name: r.profile_username,
            followers: num(r.profile_followers),
            bio: r.profile_biography ?? null,
            url: r.profile_url ?? `https://www.tiktok.com/@${r.profile_username}`,
            externalId: r.profile_id ? String(r.profile_id) : null,
          }
        : null,
    };
  }
  if (platform === "reddit") {
    return {
      externalId: String(r.post_id ?? r.url),
      text: [r.title, r.description].filter(Boolean).join(" — "),
      url: r.url ?? null,
      mediaUrl: first(r.photos),
      isVideo: Array.isArray(r.videos) && r.videos.length > 0,
      views: null,
      likes: num(r.num_upvotes),
      comments: num(r.num_comments),
      postedAt: date(r.date_posted),
      author: r.user_posted
        ? {
            handle: String(r.user_posted).replace(/^u\//, ""),
            name: r.community_name ? `${r.user_posted} · r/${r.community_name}` : r.user_posted,
            followers: null,
            url: `https://www.reddit.com/user/${r.user_posted}/`,
            externalId: r.user_id ? String(r.user_id) : null,
          }
        : null,
    };
  }
  if (platform === "linkedin") {
    return {
      externalId: String(r.id ?? r.url),
      text: r.post_text ?? r.title ?? "",
      url: r.url ?? null,
      mediaUrl: first(r.images),
      isVideo: Array.isArray(r.videos) && r.videos.length > 0,
      views: null,
      likes: num(r.num_likes),
      comments: num(r.num_comments),
      postedAt: date(r.date_posted),
      author: {
        handle: r.use_url ? handleFromUrl("linkedin", r.use_url) : null,
        name: r.user_name ?? null,
        bio: r.user_title ?? null,
        followers: num(r.user_followers),
        url: r.use_url ?? null,
        externalId: r.user_id ? String(r.user_id) : null,
      },
    };
  }
  if (platform === "facebook") {
    const att = Array.isArray(r.attachments) ? r.attachments[0] : null;
    return {
      externalId: String(r.post_id ?? r.url),
      text: r.content ?? "",
      url: r.url ?? null,
      mediaUrl: r.post_image ?? att?.url ?? null,
      isVideo: r.post_type === "Reel" || r.post_type === "video" || Boolean(r.video_view_count),
      views: num(r.video_view_count ?? r.play_count),
      likes: num(r.likes),
      comments: num(r.num_comments),
      postedAt: date(r.date_posted),
      author: {
        handle: r.page_url ? handleFromUrl("facebook", r.page_url) : (r.profile_handle ?? null),
        name: r.page_name ?? r.user_username_raw ?? null,
        followers: num(r.page_followers),
        bio: r.page_intro ?? null,
        url: r.page_url ?? r.user_url ?? null,
        externalId: r.profile_id ? String(r.profile_id) : null,
      },
    };
  }
  return null;
}
