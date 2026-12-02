import { isTimeZone } from "../lib/zoned-slots.js";
import { PROVIDER_STYLES } from "@unified-social/ai";
import { AGENT, errorSchema } from "./schemas.js";
import { badRequest } from "../services/http-errors.js";

export async function settingsRoutes(app, { svc }) {
  const { config, vault } = svc;

  // Settings are per install. `workspaceName` is the current workspace's name (kept for older
  // clients); rename workspaces with PATCH /workspaces/:id.
  const view = (req) => ({
    timezone: config.timezone,
    demoMode: Boolean(config.demoMode),
    ownerName: config.ownerName ?? "",
    workspaceName: svc.workspaces.find(req.workspace.id)?.name ?? "",
    workspace: svc.workspaces.find(req.workspace.id),
    port: config.port,
    missedPosts: config.missedPosts,
    spendCaps: config.spendCaps,
    sync: config.sync,
    ai: aiView(),
    integrations: { ...config.integrations, brightdata: svc.brightdata.view() },
  });
  const aiView = () => ({
    enabled: config.ai.enabled,
    provider: config.ai.provider,
    baseUrl: config.ai.baseUrl,
    model: config.ai.model,
    hasApiKey: Boolean(config.ai.apiKeySecretId),
    styles: PROVIDER_STYLES,
  });

  app.get(
    "/settings",
    { config: AGENT, schema: { tags: ["settings"], summary: "Non-secret settings" } },
    async (req) => view(req),
  );

  app.patch(
    "/settings",
    {
      schema: {
        tags: ["settings"],
        summary:
          "Update general settings (missed-post policy, spend caps, sync intervals, timezone, example-data mode)",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            timezone: { type: "string", minLength: 1, maxLength: 64 },
            ownerName: { type: "string", maxLength: 80 },
            workspaceName: {
              type: "string",
              maxLength: 60,
              description: "Renames the current workspace (same as PATCH /workspaces/:id)",
            },
            demoMode: {
              type: "boolean",
              description:
                "UI 'Example data' mode: show the mockup's sample content instead of real data",
            },
            missedPosts: {
              type: "object",
              additionalProperties: false,
              properties: {
                policy: { type: "string", enum: ["hold", "auto"] },
                autoPublishWindowMinutes: { type: "integer", minimum: 0, maximum: 1440 },
              },
            },
            spendCaps: {
              type: "object",
              additionalProperties: false,
              properties: {
                x: {
                  type: "object",
                  additionalProperties: false,
                  properties: { monthlyUsd: { type: "number", minimum: 0, maximum: 100000 } },
                },
                brightdata: {
                  type: "object",
                  additionalProperties: false,
                  properties: { monthlyUsd: { type: "number", minimum: 0, maximum: 100000 } },
                },
              },
            },
            sync: {
              type: "object",
              additionalProperties: false,
              properties: {
                inboxMinutes: { type: "integer", minimum: 5, maximum: 1440 },
                xInboxMinutes: { type: "integer", minimum: 15, maximum: 10080 },
                linkedinInboxMinutes: { type: "integer", minimum: 60, maximum: 10080 },
                analyticsHours: { type: "integer", minimum: 1, maximum: 168 },
                analyticsTimes: {
                  type: ["array", "null"],
                  maxItems: 24,
                  items: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
                  description:
                    'Local times to sync analytics, e.g. ["07:00","18:00"] (in sync.timeZone). Empty or null: every analyticsHours.',
                },
                timeZone: {
                  type: "string",
                  maxLength: 64,
                  description: "IANA time zone for analyticsTimes (default: the owner timezone)",
                },
              },
            },
          },
        },
        response: { 400: errorSchema },
      },
    },
    async (req) => {
      const b = req.body;
      if (b.timezone) {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: b.timezone });
        } catch {
          throw badRequest(`Unknown timezone ${b.timezone}`);
        }
        config.timezone = b.timezone;
      }
      if (typeof b.ownerName === "string") config.ownerName = b.ownerName.trim();
      const rename = typeof b.workspaceName === "string" ? b.workspaceName.trim() : "";
      if (rename && rename !== req.workspace.name)
        svc.workspaces.update(req.workspace.id, { name: rename }, req.principal);
      if (typeof b.demoMode === "boolean") config.demoMode = b.demoMode;
      if (b.missedPosts) Object.assign(config.missedPosts, b.missedPosts);
      if (b.spendCaps?.x) config.spendCaps.x = { ...config.spendCaps.x, ...b.spendCaps.x };
      if (b.spendCaps?.brightdata)
        config.spendCaps.brightdata = { ...config.spendCaps.brightdata, ...b.spendCaps.brightdata };
      if (b.sync?.timeZone !== undefined && !isTimeZone(b.sync.timeZone))
        throw badRequest(`Unknown timezone ${b.sync.timeZone}`);
      if (b.sync) Object.assign(config.sync, b.sync);
      svc.persistConfig();
      svc.audit({ actor: req.principal.actor, action: "settings.update", detail: b });
      return view(req);
    },
  );

  app.get(
    "/settings/ai",
    {
      config: AGENT,
      schema: { tags: ["ai"], summary: "AI settings (the API key is never returned)" },
    },
    async () => aiView(),
  );

  app.put(
    "/settings/ai",
    {
      schema: {
        tags: ["ai"],
        summary: "Configure optional in-app AI. The API key is stored only in the encrypted vault.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["enabled"],
          properties: {
            enabled: { type: "boolean" },
            provider: { type: ["string", "null"], enum: [...PROVIDER_STYLES, null] },
            baseUrl: { type: ["string", "null"], maxLength: 500 },
            model: { type: ["string", "null"], maxLength: 200 },
            apiKey: {
              type: ["string", "null"],
              maxLength: 1000,
              description: "Omit to keep; null or empty to remove",
            },
          },
        },
        response: { 400: errorSchema },
      },
    },
    async (req) => {
      const b = req.body;
      const next = { ...config.ai };
      for (const k of ["provider", "baseUrl", "model"]) if (k in b) next[k] = b[k] || null;
      next.enabled = b.enabled;
      if (next.baseUrl) {
        let u;
        try {
          u = new URL(next.baseUrl);
        } catch {
          throw badRequest(
            "baseUrl must be a full URL, e.g. https://api.openai.com/v1 or http://127.0.0.1:11434",
          );
        }
        if (!["http:", "https:"].includes(u.protocol)) throw badRequest("baseUrl must be http(s)");
      }
      if (next.enabled && !(next.provider && next.baseUrl && next.model)) {
        throw badRequest("To enable AI, set provider style, base URL and model.");
      }
      if (b.apiKey === null || b.apiKey === "") {
        if (next.apiKeySecretId) vault.delete(next.apiKeySecretId);
        next.apiKeySecretId = null;
      } else if (typeof b.apiKey === "string") {
        next.apiKeySecretId = vault.put(b.apiKey.trim(), next.apiKeySecretId ?? undefined);
      }
      config.ai = next;
      svc.persistConfig();
      svc.ai.rebuild();
      svc.audit({
        actor: req.principal.actor,
        action: "settings.ai.update",
        detail: {
          enabled: next.enabled,
          provider: next.provider,
          baseUrl: next.baseUrl,
          model: next.model,
          hasApiKey: Boolean(next.apiKeySecretId),
        },
      });
      return aiView();
    },
  );

  // ---------- Bright Data (opt-in, paid; owner only except reading) ----------
  app.get(
    "/settings/brightdata",
    {
      config: AGENT,
      schema: {
        tags: ["settings", "brightdata"],
        summary:
          "Bright Data settings, spend this month and runs in progress (the API key is never returned)",
      },
    },
    async () => svc.brightdata.view(),
  );

  const pf = { type: "boolean" };
  app.put(
    "/settings/brightdata",
    {
      schema: {
        tags: ["settings", "brightdata"],
        summary:
          "Configure Bright Data (owner only). The API key is stored only in the encrypted vault. Each platform has its own switch.",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            apiKey: {
              type: ["string", "null"],
              maxLength: 500,
              description: "Omit to keep; null or empty to remove",
            },
            platforms: {
              type: "object",
              additionalProperties: false,
              properties: { tiktok: pf, reddit: pf, linkedin: pf, facebook: pf },
            },
            datasets: {
              type: "object",
              additionalProperties: false,
              description: "Scraper dataset IDs (gd_…); empty restores the default",
              properties: Object.fromEntries(
                ["tiktokPosts", "redditPosts", "linkedinPosts", "facebookPagePosts"].map((k) => [
                  k,
                  { type: "string", maxLength: 60 },
                ]),
              ),
            },
            monthlyCapUsd: { type: "number", minimum: 0, maximum: 100000 },
            pricePerRecordUsd: { type: "number", minimum: 0, maximum: 1 },
            refreshHours: { type: "integer", minimum: 1, maximum: 720 },
            trendRecordsPerTerm: { type: "integer", minimum: 1, maximum: 100 },
            creatorPosts: { type: "integer", minimum: 1, maximum: 100 },
            maxRecordsPerRun: { type: "integer", minimum: 1, maximum: 1000 },
          },
        },
        response: { 400: errorSchema },
      },
    },
    async (req) => svc.brightdata.update(req.body ?? {}, req.principal, svc.persistConfig),
  );

  app.post(
    "/settings/brightdata/test",
    {
      schema: {
        tags: ["settings", "brightdata"],
        summary:
          "Check the Bright Data API key (lists at most one past snapshot; collects nothing, so nothing is billed)",
      },
    },
    async () => svc.brightdata.test(),
  );

  app.get(
    "/ai/status",
    { config: AGENT, schema: { tags: ["ai"], summary: "Optional in-app AI status" } },
    async () => svc.ai.client.status(),
  );

  app.post(
    "/ai/test",
    { schema: { tags: ["ai"], summary: "Send a tiny test prompt to the configured AI provider" } },
    async () => {
      const started = Date.now();
      try {
        const text = await svc.ai.client.complete({
          messages: [{ role: "user", content: "Reply with the single word OK." }],
          maxTokens: 16,
        });
        return { ok: true, reply: String(text).slice(0, 200), ms: Date.now() - started };
      } catch (err) {
        return {
          ok: false,
          error: err.code ?? "error",
          message: err.message,
          ms: Date.now() - started,
        };
      }
    },
  );
}
