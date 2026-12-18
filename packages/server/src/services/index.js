import { audit, saveConfig } from "@unified-social/core";
import { createNetworkService } from "./network.js";
import { createPublicMediaService } from "./public-media.js";
import { createMediaService } from "./media.js";
import { createHttp, createConnectorRegistry } from "@unified-social/providers";
import { createAiClient } from "@unified-social/ai";
import { createAssistService } from "./assist.js";
import { createAppsService } from "./apps.js";
import { createConnectionsService } from "./connections.js";
import { createUsageService } from "./usage.js";
import { createQuotaService } from "./quota.js";
import { createPostsService } from "./posts.js";
import { createCampaignsService } from "./campaigns.js";
import { createUserAnalyticsService } from "./user-analytics.js";
import { createInboxService } from "./inbox.js";
import { createMentionsService } from "./mentions.js";
import { createAnalyticsService } from "./analytics.js";
import { createSyncScheduler, createJobHandlers } from "./sync.js";
import { createScheduleWatch } from "./schedule-watch.js";
import { createScope } from "./scope.js";
import { createWorkspacesService } from "./workspaces.js";
import { createDiscoverService } from "./discover.js";
import { createBrightDataService } from "./brightdata.js";
import { createAccountTransferService } from "./account-transfer.js";
import { createUsersService } from "./users.js";
import { createInternetService } from "./internet.js";
import { createAuthLimiter } from "../security.js";

/**
 * Wire the services used by routes and jobs.
 * @param {{ ctx: { db: any, config: any, vault: any, dataDir?: string }, port: number, fetch?: typeof fetch, connectors?: Map<string, any>, now?: () => Date, sleep?: (ms: number) => Promise<void> }} opts
 */
export function createServices({
  ctx,
  port,
  fetch: doFetch,
  connectors,
  now = () => new Date(),
  sleep,
}) {
  const { db, config, vault } = ctx;
  const registry = connectors ?? createConnectorRegistry();
  const scope = createScope(db);
  // Audit events land in the workspace of the resource they touch ("post:12" -> its workspace)
  // unless the caller names one; everything else is install-wide (workspace_id NULL).
  const auditFn = (evt) =>
    audit(db, {
      ...evt,
      workspaceId:
        evt.workspaceId !== undefined ? evt.workspaceId : scope.workspaceOfResource(evt.resource),
    });
  const fetchImpl = doFetch ?? globalThis.fetch;

  // Every external call is audited (method, redacted URL, status, duration; never tokens).
  const http = createHttp({
    fetch: fetchImpl,
    onCall: (info) =>
      auditFn({
        actor: "system",
        action: `external.${info.provider}.${info.operation}`,
        resource: info.url.split("?")[0],
        detail: info,
      }),
  });

  const baseUrl = () => `http://127.0.0.1:${port}`;
  const redirectUriFor = (id, extra = {}) => {
    const c = registry.get(id);
    const host = c.redirect.hosts.includes(extra.redirectHost)
      ? extra.redirectHost
      : c.redirect.defaultHost;
    const scheme = c.redirect.scheme ?? "http";
    return `${scheme}://${host}:${port + (c.redirect.portOffset ?? 0)}${c.redirect.path}`;
  };

  // Internet mode: the public origin (https://host) when it is on, and the public redirect URI
  // a connector would use there. Platforms that only accept loopback set redirect.publicOk=false.
  const publicOrigin = () => {
    const c = config.internet;
    if (!c?.enabled || !c.publicUrl) return null;
    try {
      const u = new URL(c.publicUrl);
      return u.protocol === "https:" ? u.origin : null;
    } catch {
      return null;
    }
  };
  const publicRedirectUriFor = (id) => {
    const c = registry.get(id);
    const origin = publicOrigin();
    return origin && c && c.redirect.publicOk !== false ? `${origin}${c.redirect.path}` : null;
  };

  const usage = createUsageService({ db, config, now });
  const quota = createQuotaService({ db, now });
  const apps = createAppsService({ db, vault, connectors: registry, redirectUriFor });
  const connections = createConnectionsService({
    db,
    vault,
    connectors: registry,
    apps,
    http,
    now,
    auditFn,
    baseUrl,
    publicOrigin,
    publicRedirectUriFor,
    usage,
    quota,
    config,
  });

  // Optional AI client, rebuilt whenever AI settings change.
  const ai = {
    client: null,
    rebuild() {
      const key = config.ai.apiKeySecretId ? vault.get(config.ai.apiKeySecretId) : undefined;
      const auditedFetch = async (url, init) => {
        const started = Date.now();
        try {
          const res = await fetchImpl(url, init);
          auditFn({
            actor: "system",
            action: "external.ai.complete",
            resource: String(url),
            detail: { status: res.status, ms: Date.now() - started },
          });
          return res;
        } catch (err) {
          auditFn({
            actor: "system",
            action: "external.ai.complete",
            resource: String(url),
            detail: { status: 0, error: err.message },
          });
          throw err;
        }
      };
      this.client = createAiClient(config.ai, { apiKey: key ?? undefined, fetch: auditedFetch });
      return this.client;
    },
  };
  ai.rebuild();

  const sleepFn = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const media = createMediaService({
    db,
    dataDir: ctx.dataDir,
    audit: auditFn,
    now,
    fetch: doFetch,
    maxVideoBytes: ctx.config.media?.maxVideoBytes,
  });
  // Signed, short-lived public links for uploaded media (Instagram downloads media by URL).
  // internetState is read lazily: the internet service is created further down.
  let internet = null;
  const publicMedia = createPublicMediaService({
    db,
    vault,
    media,
    config,
    audit: auditFn,
    now,
    publicOrigin,
    internetState: () => internet?.state ?? null,
  });
  const mentions = createMentionsService({ db, connections, now });
  const posts = createPostsService({
    db,
    connections,
    audit: auditFn,
    now,
    sleep: sleepFn,
    media,
    publicMedia,
    mentions,
  });
  const campaigns = createCampaignsService({ db, audit: auditFn, now });
  const inbox = createInboxService({ db, connections, audit: auditFn, now, mentions });
  const analytics = createAnalyticsService({ db, connections, audit: auditFn, now });
  const assist = createAssistService({
    db,
    ai,
    posts,
    inbox,
    mentions,
    analytics,
    connections,
    audit: auditFn,
    config,
    scope,
  });
  const brightdata = createBrightDataService({
    db,
    config,
    vault,
    http,
    usage,
    audit: auditFn,
    now,
  });
  const discover = createDiscoverService({
    db,
    config,
    connections,
    posts,
    ai,
    audit: auditFn,
    now,
    brightdata,
  });
  brightdata.setIngest(async (run, records) => discover.ingestBrightData(run, records));
  const scheduler = createSyncScheduler({
    db,
    config,
    connections,
    now,
    discover,
    brightdata,
  });

  const persistConfig = () => {
    if (ctx.dataDir) saveConfig(ctx.dataDir, config);
  };
  const transfer = createAccountTransferService({ db, connections, audit: auditFn, now });
  const workspaces = createWorkspacesService({
    db,
    vault,
    config,
    connections,
    transfer,
    audit: auditFn,
    persistConfig,
  });
  workspaces.init();
  const network = createNetworkService({ db, config, vault, audit: auditFn, persistConfig, now });
  const users = createUsersService({ db, config, auditFn, now });
  const userAnalytics = createUserAnalyticsService({ db, users, now });
  internet = createInternetService({ config, audit: auditFn, persistConfig });
  // Sign-in attempts per address (all listeners): 10 failures in 15 minutes lock it for 15.
  const loginLimiter = createAuthLimiter({ max: 10, windowMs: 15 * 60_000, lockMs: 15 * 60_000 });

  const svc = {
    db,
    config,
    vault,
    connectors: registry,
    http,
    apps,
    connections,
    usage,
    quota,
    ai,
    now,
    posts,
    campaigns,
    inbox,
    mentions,
    analytics,
    userAnalytics,
    assist,
    discover,
    brightdata,
    scheduler,
    scope,
    workspaces,
    transfer,
    network,
    users,
    internet,
    loginLimiter,
    media,
    publicMedia,
    sleep: sleepFn,
    audit: auditFn,
    baseUrl,
    redirectUriFor,
    publicOrigin,
    publicRedirectUriFor,
    persistConfig,
    // Local https listener for https redirect URLs; startServer wires ensure() (index.js).
    httpsRedirect: { status: "off", port: null, error: null, ensure: async () => null },
  };
  svc.jobHandlers = createJobHandlers(svc);
  svc.scheduleWatch = createScheduleWatch({ posts: svc.posts });
  return svc;
}
