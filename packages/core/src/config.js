import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { writePrivateFile, mkdirPrivate } from "./fsutil.js";

export const DEFAULT_PORT = 4777;

/** @returns {object} a fresh default config */
export function defaultConfig() {
  return {
    version: 1,
    host: "127.0.0.1",
    port: DEFAULT_PORT,
    // Owner token: used by the browser UI and the CLI. Full access, including approve/publish.
    apiToken: crypto.randomBytes(32).toString("base64url"),
    // Agent token: used by the MCP server and other agents. Read + draft only (no approve/publish).
    agentToken: crypto.randomBytes(32).toString("base64url"),
    // Per-workspace agent keys ({ "<workspaceId>": token }). Each key only reaches its own
    // workspace. The legacy agentToken above is the Default workspace's key (id 1).
    workspaceAgentTokens: {},
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
    // Network mode (LAN access, off by default): a second listener on the LAN for paired
    // devices and HTTP MCP clients. HTTPS with a local CA unless plainHttp is set. `--lan` on
    // `unified-social start` turns it on for one run without changing this setting.
    network: { enabled: false, port: 4780, plainHttp: false },
    // Internet mode (off by default, explicit opt-in; see docs/NETWORK.md). A separate listener for
    // signed-in users and personal tokens only: HTTPS required (its own certificate, or a trusted
    // reverse proxy / tunnel that terminates HTTPS), requests must use publicUrl or the optional
    // split-host uiUrl, and no local shortcuts (owner token, paired devices, pairing codes, OAuth,
    // PC-only settings).
    internet: {
      enabled: false,
      port: 4781,
      bindHost: "127.0.0.1",
      publicUrl: "",
      uiUrl: "",
      trustGatewayHttp: false,
      trustGatewayHost: false,
      trustedProxies: ["127.0.0.1", "::1"],
      tlsCertFile: null,
      tlsKeyFile: null,
      allowAgentKeys: false,
    },
    // UI "Example data" demo mode (off by default). Never mixes with real data.
    demoMode: false,
    // Shown in the UI's avatar and post previews; optional.
    ownerName: "",
    workspaceName: "",
    ai: { enabled: false, provider: null, baseUrl: null, model: null, apiKeySecretId: null },
    integrations: {
      reddit: { enabled: false },
      // Bright Data Web Scraper API: paid, opt-in, owner only. Public data only (no logins or
      // cookies). Each platform has its own switch; TikTok and LinkedIn show a terms warning.
      // Dataset IDs are from https://docs.brightdata.com/scrapers.json (checked 2026-10-23) and
      // can be changed here if Bright Data replaces a scraper.
      brightdata: {
        enabled: false,
        apiKeySecretId: null,
        platforms: { tiktok: false, reddit: false, linkedin: false, facebook: false },
        datasets: {
          tiktokPosts: "gd_lu702nij2f790tmv9h",
          redditPosts: "gd_lvz8ah06191smkebj4",
          linkedinPosts: "gd_lyy3tktm25m4avu764",
          facebookPagePosts: "gd_lkaxegm826bjpoo9m5",
        },
        pricePerRecordUsd: 0.0015, // pay as you go: $1.50 per 1,000 records
        refreshHours: 24,
        trendRecordsPerTerm: 10,
        creatorPosts: 10,
        maxRecordsPerRun: 100,
        pollSeconds: 30,
        maxPollMinutes: 60,
      },
    },
    // X API and Bright Data are pay-per-use. Calls are blocked once the estimated month-to-date
    // spend (plus Bright Data runs still in progress) reaches the cap.
    spendCaps: { x: { monthlyUsd: 5 }, brightdata: { monthlyUsd: 5 } },
    // LinkedIn's Development tier allows 100 calls per member and 500 per app per day, so its
    // inbox syncs less often.
    sync: { inboxMinutes: 15, xInboxMinutes: 60, linkedinInboxMinutes: 180, analyticsHours: 24 },
    // Local daily call budget kept under LinkedIn's limits (raise after Standard tier approval).
    linkedin: { dailyCallsPerMember: 90, dailyCallsPerApp: 450 },
    // Media store limits. Images stay at 20 MB; videos default to 4 GiB (streamed to disk).
    // Raise or lower maxVideoBytes here if you need larger YouTube uploads (API allows 256 GB).
    media: { maxVideoBytes: 4 * 1024 * 1024 * 1024 },
    // Legacy: comments/insights now turn on when a TikTok Accounts API app is connected.
    tiktok: { businessApi: false },
    // Trends / Influencers collectors. Instagram hashtag search is free (30 unique hashtags per
    // IG account per 7 days); X search is billed, opt-in per topic and capped by spendCaps.x.
    trends: { refreshHours: 12, xRefreshHours: 24, xMaxResults: 10, igMediaLimit: 25, maxTerms: 5 },
  };
}

/**
 * Analytics sync times for NEW installs only (not merged into existing configs): local "HH:MM"
 * times in sync.timeZone. Remove analyticsTimes (or set it to []) to use analyticsHours again.
 */
export const NEW_INSTALL_SYNC = { analyticsTimes: ["07:00", "18:00"], timeZone: "America/Chicago" };

function deepMerge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra ?? {})) {
    out[k] =
      v && typeof v === "object" && !Array.isArray(v) && base[k] && typeof base[k] === "object"
        ? deepMerge(base[k], v)
        : v;
  }
  return out;
}

/**
 * Load config.json from the data dir, creating it (mode 0600) on first run.
 * The host is always forced to 127.0.0.1: the service must never listen on other interfaces.
 * @param {string} dataDir
 */
export function loadConfig(dataDir) {
  mkdirPrivate(dataDir);
  const file = path.join(dataDir, "config.json");
  let cfg;
  if (fs.existsSync(file)) {
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    cfg = deepMerge(defaultConfig(), stored);
    // Persist newly introduced defaults (e.g. agentToken) so generated secrets stay stable.
    if (JSON.stringify(cfg) !== JSON.stringify(deepMerge(stored, {}))) saveConfig(dataDir, cfg);
  } else {
    cfg = defaultConfig();
    // New installs sync analytics at 07:00 and 18:00 Central; existing installs keep their
    // config (without analyticsTimes they keep the analyticsHours slot).
    cfg.sync = { ...cfg.sync, ...NEW_INSTALL_SYNC };
    saveConfig(dataDir, cfg);
  }
  cfg.host = "127.0.0.1";
  return cfg;
}

/** @param {string} dataDir @param {object} cfg */
export function saveConfig(dataDir, cfg) {
  const file = path.join(dataDir, "config.json");
  writePrivateFile(file, JSON.stringify(cfg, null, 2) + "\n");
}
