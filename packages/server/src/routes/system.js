import { listProviders } from "@unified-social/providers";
import { listJobs } from "@unified-social/jobs";
import { AGENT } from "./schemas.js";

export async function systemRoutes(app, { svc, version }) {
  const { db, config } = svc;
  // A job belongs to the workspace of the post / variant / account in its payload.
  const jobWorkspace = (j) => {
    const p = j.payload ?? {};
    if (p.postId) return svc.scope.workspaceOf("post", p.postId);
    if (p.accountId) return svc.scope.workspaceOf("account", p.accountId);
    if (p.variantId)
      return db
        .prepare(
          "SELECT p.workspace_id FROM post_variants v JOIN posts p ON p.id = v.post_id WHERE v.id = ?",
        )
        .pluck()
        .get(p.variantId);
    return null;
  };

  app.get(
    "/health",
    {
      config: AGENT,
      schema: {
        tags: ["system"],
        summary: "Liveness check (no auth)",
        security: [],
        response: {
          200: {
            type: "object",
            properties: {
              status: { type: "string" },
              name: { type: "string" },
              version: { type: "string" },
              time: { type: "string" },
              ai: { type: "object", properties: { enabled: { type: "boolean" } } },
              via: {
                type: "string",
                enum: ["local", "lan", "internet"],
                description:
                  "local = the PC (loopback); lan = another device (network mode); internet = internet mode",
              },
              standby: {
                type: "boolean",
                description:
                  "true = standby copy: no publishing, no job runner, no outbound platform calls",
              },
            },
          },
        },
      },
    },
    async (req) => ({
      status: "ok",
      name: "unified-social",
      version,
      time: new Date().toISOString(),
      ai: { enabled: svc.ai.client.enabled },
      via: req.via ?? "local",
      standby: Boolean(svc.standby),
    }),
  );

  app.get(
    "/whoami",
    {
      config: AGENT,
      schema: {
        tags: ["system"],
        summary: "Role of the presented token (owner or agent) and the workspace it acts in",
      },
    },
    async (req) => ({ ...req.principal, workspace: req.workspace }),
  );

  app.get(
    "/providers",
    {
      config: AGENT,
      schema: { tags: ["accounts"], summary: "Platform adapters available to this user" },
    },
    async () =>
      listProviders(config).map((p) => ({
        id: p.id,
        name: p.name,
        optIn: p.optIn,
        capabilities: p.capabilities,
        notes: p.notes,
        implemented: Boolean(p.implemented),
      })),
  );

  app.get(
    "/jobs",
    {
      config: AGENT,
      schema: { tags: ["system"], summary: "Scheduled and past jobs of the current workspace" },
    },
    async (req) => listJobs(db).filter((j) => jobWorkspace(j) === req.workspace.id),
  );

  app.get(
    "/audit-events",
    {
      config: AGENT,
      schema: {
        tags: ["system"],
        summary:
          "Most recent audit events of the current workspace. The owner can add install-wide events (developer apps, settings, external API calls, workspace deletions) with includeInstall=true.",
        querystring: {
          type: "object",
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 1000, default: 200 },
            action: { type: "string" },
            includeInstall: { type: "boolean", default: false },
          },
        },
      },
    },
    async (req) => {
      const install = req.query.includeInstall && req.principal.role === "owner" ? 1 : 0;
      const where = ["(workspace_id = ? OR (? = 1 AND workspace_id IS NULL))"];
      const args = [req.workspace.id, install];
      if (req.query.action) {
        where.push("action LIKE ?");
        args.push(`${req.query.action}%`);
      }
      return db
        .prepare(`SELECT * FROM audit_events WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`)
        .all(...args, req.query.limit);
    },
  );
}

export async function usageRoutes(app, { svc }) {
  app.get(
    "/usage",
    {
      config: { agent: true },
      schema: {
        tags: ["system"],
        summary: "Estimated month-to-date API spend and the monthly cap (X or Bright Data)",
        querystring: {
          type: "object",
          properties: {
            provider: { type: "string", enum: ["x", "brightdata", "youtube"], default: "x" },
          },
        },
      },
    },
    async (req) => {
      if (req.query.provider === "youtube") return svc.quota.snapshot("youtube");
      return svc.usage.summary(req.query.provider);
    },
  );
}
