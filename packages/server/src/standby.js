/**
 * Standby mode: a full, browsable copy of Unified Social that never acts on its own. Used while a
 * second machine (for example a new server) is prepared next to the PC that still owns the
 * schedule. In standby:
 *  - the job runner (publishing, Meta schedule checks, inbox/analytics syncs, Bright Data polls)
 *    and the sync scheduler are not started, so pending jobs are never claimed;
 *  - every outbound HTTP call (platform APIs, Bright Data, AI, media URL fetches) is refused
 *    before it leaves the process, so nothing can publish, reply or bill.
 * Turn it on with `start --standby` or UNIFIED_SOCIAL_STANDBY=1. It is deliberately not a
 * config.json setting, so copying config from another machine can't turn it off.
 */

const TRUE = new Set(["1", "true", "yes", "on"]);

/** @param {{ flags?: Record<string, any>, env?: NodeJS.ProcessEnv }} o */
export function standbyRequested({ flags = {}, env = process.env } = {}) {
  if (flags.standby === false) return false;
  if (flags.standby === true || flags.standby === "true") return true;
  return TRUE.has(
    String(env.UNIFIED_SOCIAL_STANDBY ?? "")
      .trim()
      .toLowerCase(),
  );
}

export class StandbyError extends Error {
  constructor(url) {
    super(
      `Standby mode: outbound call to ${safeOrigin(url)} was blocked. This copy of Unified Social does not publish, sync or call platform APIs until standby is turned off.`,
    );
    this.name = "StandbyError";
    this.code = "standby_outbound_blocked";
    this.kind = "network";
    this.provider = "standby";
  }
}

function safeOrigin(url) {
  try {
    return new URL(String(url?.url ?? url)).origin;
  } catch {
    return "an external address";
  }
}

/**
 * A fetch that refuses every request. `onBlocked` is told about each attempt (for logs/audit).
 * @param {{ onBlocked?: (url: string) => void }} [o]
 * @returns {typeof fetch}
 */
export function standbyFetch({ onBlocked } = {}) {
  return async (input) => {
    const err = new StandbyError(input);
    try {
      onBlocked?.(safeOrigin(input));
    } catch {
      /* logging must not change the outcome */
    }
    throw err;
  };
}

/**
 * Internet-mode override from the environment (UNIFIED_SOCIAL_INTERNET_URL=https://host): turns
 * internet mode on for this run with that public URL, without relying on config.json (which may
 * be replaced by a copy from another machine). Other internet settings keep their saved values.
 * @param {any} config the loaded config (changed in memory only)
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string|null} the URL applied, or null
 */
export function applyInternetEnv(config, env = process.env) {
  const raw = String(env.UNIFIED_SOCIAL_INTERNET_URL ?? "").trim();
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`UNIFIED_SOCIAL_INTERNET_URL is not a URL: ${raw}`);
  }
  if (u.protocol !== "https:")
    throw new Error("UNIFIED_SOCIAL_INTERNET_URL must start with https://");
  const publicUrl = u.href.replace(/\/+$/, "");
  const port = env.UNIFIED_SOCIAL_INTERNET_PORT ? Number(env.UNIFIED_SOCIAL_INTERNET_PORT) : null;
  const uiUrl = String(env.UNIFIED_SOCIAL_UI_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (uiUrl) {
    let ui;
    try {
      ui = new URL(uiUrl);
    } catch {
      throw new Error(`UNIFIED_SOCIAL_UI_URL is not a URL: ${uiUrl}`);
    }
    if (ui.protocol !== "https:") throw new Error("UNIFIED_SOCIAL_UI_URL must start with https://");
  }
  const bindHost = String(env.UNIFIED_SOCIAL_INTERNET_BIND_HOST ?? "").trim();
  const trustGatewayHttp = env.UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP === "true";
  const trustGatewayHost = env.UNIFIED_SOCIAL_TRUST_GATEWAY_HOST === "true";
  const proxies = String(env.UNIFIED_SOCIAL_TRUSTED_PROXIES ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  config.internet = {
    ...(config.internet ?? {}),
    enabled: true,
    publicUrl,
    ...(uiUrl ? { uiUrl } : {}),
    ...(bindHost ? { bindHost } : {}),
    ...(trustGatewayHttp ? { trustGatewayHttp: true } : {}),
    ...(trustGatewayHost ? { trustGatewayHost: true } : {}),
    ...(proxies.length ? { trustedProxies: proxies } : {}),
    ...(port ? { port } : {}),
  };
  return publicUrl;
}
