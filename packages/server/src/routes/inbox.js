import { AGENT, idParam } from "./schemas.js";
import { badRequest } from "../services/http-errors.js";

const INBOX_TYPES = ["all", "post", "comment", "reply", "mention", "needs_reply"];

export async function inboxRoutes(app, { svc }) {
  const { inbox, analytics, connections } = svc;

  app.get(
    "/inbox",
    {
      config: AGENT,
      schema: {
        tags: ["inbox"],
        summary: "Posts, comments, replies and mentions with their reply drafts",
        description:
          "Items of the current workspace, newest first. `type=needs_reply` returns comments, replies, mentions and other people's posts that are open and have no sent reply (it ignores `status`); the account's own posts and replies never need a reply. Posts carry `thread_count` and `thread_needs_reply`.",
        querystring: {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["open", "replied", "done", "archived", "held", "rejected", "all"],
              default: "open",
            },
            type: { type: "string", enum: INBOX_TYPES, default: "all" },
            platform: {
              type: "string",
              enum: ["facebook", "instagram", "x", "linkedin", "youtube", "tiktok"],
            },
            accountId: { type: "integer" },
            postExternalId: { type: "string", maxLength: 200 },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
          },
        },
      },
    },
    async (req) => inbox.list({ ...req.query, workspaceId: req.workspace.id }),
  );

  app.get(
    "/inbox/counts",
    {
      config: AGENT,
      schema: {
        tags: ["inbox"],
        summary: "Counts for the inbox filter chips (all, posts, needs reply, mentions)",
        querystring: {
          type: "object",
          properties: {
            platform: {
              type: "string",
              enum: ["facebook", "instagram", "x", "linkedin", "youtube", "tiktok"],
            },
            accountId: { type: "integer" },
          },
        },
      },
    },
    async (req) => inbox.counts({ ...req.query, workspaceId: req.workspace.id }),
  );

  app.get(
    "/inbox/:id/thread",
    {
      config: AGENT,
      schema: {
        tags: ["inbox"],
        summary: "A post with its comments and replies as a tree",
        description:
          "`:id` may be the post or any comment or reply in its thread. `post.synthetic` is true when the post itself was never synced (the text then comes from the published post, if any).",
        params: idParam,
      },
    },
    async (req) => inbox.thread(req.params.id),
  );

  app.post(
    "/inbox/:id/status",
    {
      schema: {
        tags: ["inbox"],
        summary: "Triage an inbox item",
        params: idParam,
        body: {
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: { status: { type: "string", enum: ["open", "done", "archived"] } },
        },
      },
    },
    async (req) => inbox.setStatus(req.params.id, req.body.status, req.principal),
  );

  app.post(
    "/inbox/:id/moderate",
    {
      schema: {
        tags: ["inbox"],
        summary: "Hold, approve or reject a comment on the platform (YouTube)",
        params: idParam,
        body: {
          type: "object",
          required: ["action"],
          additionalProperties: false,
          properties: { action: { type: "string", enum: ["hold", "approve", "reject"] } },
        },
      },
    },
    async (req) => inbox.moderate(req.params.id, req.body.action, req.principal),
  );

  app.post(
    "/inbox/:id/reply-drafts",
    {
      config: AGENT,
      schema: {
        tags: ["inbox"],
        summary: "Draft a reply (agents included). Sending requires owner approval.",
        params: idParam,
        body: {
          type: "object",
          required: ["text"],
          additionalProperties: false,
          properties: {
            text: { type: "string", minLength: 1, maxLength: 5000 },
            tone: { type: "string", maxLength: 50 },
            mentions: {
              type: "array",
              maxItems: 20,
              description:
                "LinkedIn Page mentions in this text. Each: { urn (from GET /v1/linkedin/mentions/lookup), text (the Page name or @ + name as written in the text; default @ + name), name (optional, must be the exact Page name), start (optional UTF-16 offset) }. Omit to keep stored mentions (any whose text no longer appears is dropped and listed in droppedMentions); [] removes them. LinkedIn only.",
              items: {
                type: "object",
                required: ["urn"],
                additionalProperties: false,
                properties: {
                  urn: { type: "string", maxLength: 100 },
                  text: { type: "string", maxLength: 300 },
                  name: { type: "string", maxLength: 300 },
                  start: { type: "integer", minimum: 0 },
                  type: { type: "string", maxLength: 30 },
                  length: { type: "integer", minimum: 0 },
                },
              },
            },
          },
        },
      },
    },
    async (req, reply) =>
      reply
        .code(201)
        .send(inbox.createDraft(req.params.id, req.body, req.principal, req.workspace.id)),
  );

  app.patch(
    "/reply-drafts/:id",
    {
      config: AGENT,
      schema: {
        tags: ["inbox"],
        summary: "Edit a reply draft",
        params: idParam,
        body: {
          type: "object",
          required: ["text"],
          additionalProperties: false,
          properties: {
            text: { type: "string", minLength: 1, maxLength: 5000 },
            mentions: {
              type: "array",
              maxItems: 20,
              description:
                "LinkedIn Page mentions in this text. Each: { urn (from GET /v1/linkedin/mentions/lookup), text (the Page name or @ + name as written in the text; default @ + name), name (optional, must be the exact Page name), start (optional UTF-16 offset) }. Omit to keep stored mentions (any whose text no longer appears is dropped and listed in droppedMentions); [] removes them. LinkedIn only.",
              items: {
                type: "object",
                required: ["urn"],
                additionalProperties: false,
                properties: {
                  urn: { type: "string", maxLength: 100 },
                  text: { type: "string", maxLength: 300 },
                  name: { type: "string", maxLength: 300 },
                  start: { type: "integer", minimum: 0 },
                  type: { type: "string", maxLength: 30 },
                  length: { type: "integer", minimum: 0 },
                },
              },
            },
          },
        },
      },
    },
    async (req) => inbox.updateDraft(req.params.id, req.body, req.principal, req.workspace.id),
  );

  app.post(
    "/reply-drafts/:id/approve-send",
    {
      schema: {
        tags: ["inbox"],
        summary: "Owner approves a reply draft and sends it",
        params: idParam,
      },
    },
    async (req) => inbox.approveAndSend(req.params.id, req.principal),
  );

  app.get(
    "/analytics/summary",
    {
      config: AGENT,
      schema: {
        tags: ["analytics"],
        summary: "Daily metric snapshots per account",
        querystring: {
          type: "object",
          properties: { days: { type: "integer", minimum: 1, maximum: 365, default: 30 } },
        },
      },
    },
    async (req) => analytics.summary({ days: req.query.days, workspaceId: req.workspace.id }),
  );

  app.get(
    "/analytics/overview",
    {
      config: AGENT,
      schema: {
        tags: ["analytics"],
        summary:
          "Dashboard overview: KPIs vs previous period, daily series, top posts, per-account table",
        querystring: {
          type: "object",
          properties: { days: { type: "integer", minimum: 1, maximum: 365, default: 30 } },
        },
      },
    },
    async (req) => analytics.overview({ days: req.query.days, workspaceId: req.workspace.id }),
  );

  app.post(
    "/sync",
    {
      schema: {
        tags: ["system"],
        summary:
          "Run inbox and/or analytics sync now (X reads are billed and count toward your cap)",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            accountId: { type: "integer" },
            kind: {
              type: "string",
              enum: ["inbox", "metrics", "all", "backfill"],
              default: "all",
              description:
                "backfill queues a one-time analytics history backfill (Facebook, Instagram, LinkedIn, YouTube; free APIs, runs in small background steps)",
            },
          },
        },
      },
    },
    async (req) => {
      const { accountId, kind = "all" } = req.body ?? {};
      const accounts = connections
        .listAccounts({ workspaceId: req.workspace.id })
        .filter((a) => a.status !== "disconnected" && (!accountId || a.id === accountId));
      if (accountId && accounts.length === 0)
        throw badRequest(`Account ${accountId} is not connected`);
      if (kind === "backfill") return analytics.startBackfill(accounts.map((a) => a.id));
      const results = [];
      for (const a of accounts) {
        for (const k of kind === "all" ? ["inbox", "metrics"] : [kind]) {
          try {
            results.push({
              kind: k,
              ...(k === "inbox"
                ? await inbox.syncAccount(a.id)
                : await analytics.syncAccount(a.id)),
            });
          } catch (err) {
            results.push({
              kind: k,
              accountId: a.id,
              error: err.message,
              errorKind: err.kind ?? null,
            });
          }
        }
      }
      return { results };
    },
  );
}
