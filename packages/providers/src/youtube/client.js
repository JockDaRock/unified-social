import { ProviderError } from "../lib/http.js";
import { refreshTokens } from "./oauth.js";

export const YT_API = "https://www.googleapis.com/youtube/v3";
export const YT_UPLOAD = "https://www.googleapis.com/upload/youtube/v3";
export const YT_ANALYTICS = "https://youtubeanalytics.googleapis.com/v2";
const PROVIDER = "youtube";

/** Quota units (https://developers.google.com/youtube/v3/determine_quota_cost). */
export const YT_COST = {
  "videos.insert": { bucket: "videos.insert", units: 1 },
  "videos.update": { bucket: "general", units: 50 },
  "videos.delete": { bucket: "general", units: 50 },
  "videos.list": { bucket: "general", units: 1 },
  "channels.list": { bucket: "general", units: 1 },
  "playlistItems.list": { bucket: "general", units: 1 },
  "commentThreads.list": { bucket: "general", units: 1 },
  "commentThreads.insert": { bucket: "general", units: 50 },
  "comments.list": { bucket: "general", units: 1 },
  "comments.insert": { bucket: "general", units: 50 },
  "comments.setModerationStatus": { bucket: "general", units: 50 },
  "thumbnails.set": { bucket: "general", units: 50 },
  "videoCategories.list": { bucket: "general", units: 1 },
  "analytics.reports.query": { bucket: "general", units: 1 },
};

export const YT_LIMITS = { "videos.insert": 100, general: 10_000 };

export function classifyYoutubeError(status, data, headers) {
  const err = data?.error;
  const reason = err?.errors?.[0]?.reason ?? err?.status ?? "";
  const msg = `YouTube: ${err?.message ?? reason ?? `HTTP ${status}`}`;
  if (status === 401 || reason === "authError" || reason === "unauthorized")
    return { kind: "auth", message: msg };
  if (
    status === 403 &&
    /quotaExceeded|dailyLimitExceeded|uploadLimitExceeded/i.test(`${reason} ${err?.message ?? ""}`)
  ) {
    return {
      kind: "quota",
      message:
        "YouTube's daily API quota for this Google Cloud project is used up (100 uploads or 10,000 other units, reset at midnight Pacific Time). Try again tomorrow, or request a quota increase in Google Cloud.",
    };
  }
  if (status === 403) return { kind: "permission", message: msg };
  if (status === 404) return { kind: "not_found", message: msg };
  if (status === 429) {
    const ra = Number(headers?.get?.("retry-after"));
    return { kind: "rate_limit", message: msg, retryAfterSec: Number.isFinite(ra) ? ra : 60 };
  }
  if (status >= 500) return { kind: "server", message: msg };
  return { kind: "invalid", message: msg };
}

export function pacificDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function friendlyQuota(bucket, used, limit, units) {
  const what =
    bucket === "videos.insert"
      ? `YouTube upload quota (${used} of ${limit} videos.insert calls used today, Pacific Time)`
      : `YouTube Data API quota (${used} of ${limit} units used today, Pacific Time)`;
  return new ProviderError(
    `${what}. This call needs ${units} more. Wait until midnight Pacific Time, or request a quota increase in Google Cloud.`,
    { provider: PROVIDER, kind: "quota", detail: { bucket, used, limit, units } },
  );
}

/**
 * One refresh in flight per account context. A sync can issue several YouTube calls at once; they
 * share one refresh instead of each posting the refresh token to Google.
 */
const inflightRefresh = new WeakMap();

function refreshOnce(ac) {
  let p = inflightRefresh.get(ac);
  if (!p) {
    p = refreshTokens(ac)
      .then((next) => {
        // Keep the caller's context current so clients created later (e.g. listOwnPosts inside
        // fetchInbox) don't refresh the same expired access token a second time.
        ac.tokens = { ...ac.tokens, ...next };
        ac.saveTokens?.(ac.tokens);
        return ac.tokens;
      })
      .finally(() => inflightRefresh.delete(ac));
    inflightRefresh.set(ac, p);
  }
  return p;
}

export function createYoutubeClient(ac) {
  const http = ac.http;
  // Read tokens from the shared context on every use, not a copy taken at creation.
  const current = () => ac.tokens ?? {};

  async function authHeaders() {
    return { authorization: `Bearer ${current().accessToken}` };
  }

  async function refreshIfNeeded() {
    const tokens = current();
    const exp = tokens.expiresAt ? Date.parse(tokens.expiresAt) : 0;
    if (exp && exp - Date.now() > 60_000) return;
    if (!tokens.refreshToken) return;
    await refreshOnce(ac);
  }

  async function request(opts) {
    await refreshIfNeeded();
    const cost = opts.cost ?? YT_COST[opts.operation];
    if (cost && ac.quota) ac.quota.guard(cost.bucket, cost.units);
    const doCall = async () =>
      http.request({
        provider: PROVIDER,
        classify: classifyYoutubeError,
        ...opts,
        headers: { ...(await authHeaders()), ...(opts.headers ?? {}) },
      });
    const sent = current().accessToken;
    let res;
    try {
      res = await doCall();
    } catch (err) {
      if (err?.kind === "auth" && current().refreshToken) {
        // If a concurrent call already replaced the access token, just retry with the new one.
        if (current().accessToken === sent) await refreshOnce(ac);
        res = await doCall();
      } else {
        throw err;
      }
    }
    if (cost && ac.quota) ac.quota.consume(cost.bucket, cost.units);
    return res;
  }

  function api(operation, path, opts = {}) {
    return request({
      operation,
      url: `${opts.root ?? YT_API}${path}`,
      cost: YT_COST[operation],
      ...opts,
    });
  }

  return { request, api, tokens: current };
}

export { friendlyQuota };
