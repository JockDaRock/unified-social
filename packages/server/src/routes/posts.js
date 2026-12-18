import { permissions } from "@unified-social/core";
import { AGENT, errorSchema, idParam } from "./schemas.js";

const mediaSchema = {
  type: "object",
  required: ["type"],
  additionalProperties: false,
  properties: {
    type: { type: "string", enum: ["image", "video"] },
    url: {
      type: "string",
      maxLength: 2000,
      description: "Public https URL (required for Instagram images)",
    },
    mediaId: {
      type: "string",
      pattern: "^med_[a-f0-9]{24}$",
      description:
        "An upload from POST /v1/media or /v1/media/upload (works from any device; preferred)",
    },
    path: {
      type: "string",
      maxLength: 1000,
      description:
        "Local file path on the PC running Unified Social (Windows paths are fine). Files on another computer can't be read: upload them and use mediaId. Agents get 400 for a path that isn't on the PC.",
    },
    altText: { type: "string", maxLength: 1000 },
    // Read-only fields echoed back from GET (ignored on input).
    mimeType: { type: "string", maxLength: 100 },
    name: { type: "string", maxLength: 200 },
    size: { type: "integer" },
    width: { type: ["integer", "null"] },
    height: { type: ["integer", "null"] },
    durationMs: { type: ["integer", "null"] },
    missing: { type: "boolean" },
  },
};
const variantSchema = {
  type: "object",
  required: ["accountId"],
  additionalProperties: false,
  properties: {
    accountId: { type: "integer", minimum: 1 },
    text: { type: "string", maxLength: 10000, description: "Defaults to the post content" },
    link: { type: ["string", "null"], maxLength: 2000, description: "Facebook link posts" },
    media: { type: "array", maxItems: 20, items: mediaSchema },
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
    nativeSchedule: {
      type: "boolean",
      description: "Facebook / YouTube: use native scheduling when possible (default true)",
    },
    title: {
      type: "string",
      maxLength: 100,
      description: "YouTube title (also accepted in options)",
    },
    options: {
      type: "object",
      additionalProperties: true,
      description:
        "Per-platform fields. YouTube: title, tags, categoryId, privacyStatus (public|unlisted|private), madeForKids, containsSyntheticMedia, shorts, thumbnailMediaId.",
      properties: {
        title: { type: "string", maxLength: 100 },
        tags: { type: "array", items: { type: "string" } },
        categoryId: { type: "string" },
        privacy: { type: "string", enum: ["public", "unlisted", "private"] },
        privacyStatus: { type: "string", enum: ["public", "unlisted", "private"] },
        madeForKids: { type: "boolean" },
        containsSyntheticMedia: { type: "boolean" },
        short: { type: "boolean" },
        shorts: { type: "boolean" },
        thumbnailMediaId: { type: "string", pattern: "^med_[a-f0-9]{24}$" },
        link: { type: ["string", "null"] },
        nativeSchedule: { type: "boolean" },
      },
    },
  },
};
const postBody = {
  content: {
    type: "string",
    maxLength: 10000,
    description:
      "Text for all platforms. Optional when every variant has its own text; otherwise each account without its own text uses this.",
  },
  variants: { type: "array", maxItems: 20, items: variantSchema },
  scheduledAt: {
    type: ["string", "null"],
    format: "date-time",
    description:
      "Suggested publish time. Setting it makes the publish option 'schedule' unless publishMode says otherwise; scheduling itself needs owner approval.",
  },
  publishMode: {
    type: ["string", "null"],
    enum: ["now", "schedule", null],
    description:
      "What the owner's Approve does: 'now' publishes immediately on approval, 'schedule' schedules for scheduledAt. Agents may set it; only the owner can approve.",
  },
  campaignIds: {
    type: "array",
    maxItems: 50,
    items: { type: "integer", minimum: 1 },
    description:
      "Campaigns this post belongs to (0..n). Replaces the post's campaign list. Changing only campaignIds never changes the post's status, approval or schedule, and works on any post.",
  },
};
const postSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    id: { type: "integer" },
    status: { type: "string" },
    origin: { type: "string" },
    content: { type: "string" },
    scheduled_at: { type: ["string", "null"] },
    publish_mode: { type: ["string", "null"] },
    campaigns: { type: "array", items: { type: "object", additionalProperties: true } },
  },
};

const { EDITOR_EDITABLE_STATUSES } = permissions;

export async function postRoutes(app, { svc }) {
  const { posts } = svc;

  app.get(
    "/posts",
    {
      config: AGENT,
      schema: {
        tags: ["posts"],
        summary: "List posts (board) with per-account variants",
        querystring: {
          type: "object",
          properties: {
            status: { type: "string" },
            campaignId: { type: "integer", minimum: 1, description: "Only posts in this campaign" },
          },
        },
        response: { 200: { type: "array", items: postSchema } },
      },
    },
    async (req) =>
      posts.listPosts({
        status: req.query.status,
        campaignId: req.query.campaignId,
        workspaceId: req.workspace.id,
      }),
  );

  app.get(
    "/posts/scheduler-check",
    {
      config: AGENT,
      schema: {
        tags: ["posts"],
        summary:
          "Read-only safety net: Scheduled posts in this workspace with a target that has no queued publish job and no native schedule (they would never publish). Changes nothing.",
      },
    },
    async (req) => {
      const stranded = posts.strandedScheduled().filter((p) => p.workspaceId === req.workspace.id);
      return { ok: stranded.length === 0, stranded };
    },
  );

  app.get(
    "/posts/:id",
    {
      config: AGENT,
      schema: {
        tags: ["posts"],
        summary: "One post with variants, publications and approval",
        params: idParam,
      },
    },
    async (req) => ({
      ...posts.getPost(req.params.id),
      metrics: svc.analytics.postMetrics(req.params.id),
    }),
  );

  app.post(
    "/posts",
    {
      config: AGENT,
      schema: {
        tags: ["posts"],
        summary: "Create a draft (agents included). It never publishes; approval is owner-only.",
        body: {
          type: "object",
          additionalProperties: false,
          properties: { ...postBody, status: { type: "string", enum: ["draft", "suggested"] } },
        },
        response: { 201: postSchema, 400: errorSchema },
      },
    },
    async (req, reply) =>
      reply.code(201).send(posts.createDraft(req.body, req.principal, req.workspace.id)),
  );

  app.patch(
    "/posts/:id",
    {
      config: AGENT,
      schema: {
        tags: ["posts"],
        summary:
          "Edit a draft (agents: drafts only). Editing an approved post sends it back to draft. A body with only campaignIds just retags the post (any status, agents included).",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...postBody,
            status: {
              type: "string",
              enum: ["draft", "suggested"],
              description: "Move between AI Suggested and Drafts (any edit clears an approval)",
            },
          },
        },
        response: { 409: errorSchema },
      },
    },
    async (req) => {
      const { campaignIds, ...patch } = req.body ?? {};
      // Editors edit Suggested and Draft/Pending posts only; editing (or moving back to Draft) an
      // approved, scheduled or published post needs Publisher.
      const cur = posts.getPost(req.params.id);
      if (Object.keys(patch).length) {
        if (!EDITOR_EDITABLE_STATUSES.has(cur.status)) {
          req.access.require("posts.edit_any");
          if (patch.status === "draft") req.access.require("posts.unschedule");
        }
      } else if (campaignIds) req.access.require("campaigns.edit");
      // Campaign tags alone are planning data: they don't reopen the post as a draft.
      if (Object.keys(patch).length) posts.updateDraft(req.params.id, patch, req.principal);
      if (campaignIds) return posts.setCampaigns(req.params.id, campaignIds, req.principal);
      return posts.getPost(req.params.id);
    },
  );

  app.delete(
    "/posts/:id",
    {
      schema: {
        tags: ["posts"],
        summary:
          "Delete a post. Posts that already went out (published, or sent to the TikTok inbox) are hidden from Unified Social only: they stay on the social platform, and their publications and metrics history are kept. Scheduled posts must be cancelled first; publishing posts can be deleted once they finish",
        description:
          "Returns { ok, id } and, for a post that already went out, softDeleted: true. Nothing is deleted on the social platform.",
        params: idParam,
        response: { 409: errorSchema },
      },
    },
    async (req) => posts.remove(req.params.id, req.principal),
  );

  app.post(
    "/posts/:id/approve",
    {
      schema: {
        tags: ["posts"],
        summary:
          "Owner approval, applying the post's publish option: 'now' approves and publishes immediately; 'schedule' approves and schedules for `at` (or the post's scheduledAt; Facebook uses Meta native scheduling where it qualifies); 'hold' approves without publishing (API only). With no option in the body or on the post it returns 400 publish_option_required; a past or <1 minute time returns 400 schedule_time_passed and approves nothing.",
        params: idParam,
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            publish: { type: "string", enum: ["now", "schedule", "hold"] },
            at: { type: "string", format: "date-time" },
          },
        },
        response: { 400: errorSchema, 409: errorSchema },
      },
    },
    async (req) => {
      // Approve applies the publish option, so it also needs that capability.
      const b = req.body ?? {};
      const cur = posts.getPost(req.params.id);
      const mode = b.publish ?? cur.publish_mode ?? (cur.scheduled_at ? "schedule" : null);
      if (mode === "now") req.access.require("posts.publish");
      if (mode === "schedule") req.access.require("posts.schedule");
      return posts.approve(req.params.id, req.principal, b);
    },
  );

  app.post(
    "/posts/:id/schedule",
    {
      schema: {
        tags: ["posts"],
        summary:
          "Schedule an approved post. Facebook uses Meta native scheduling (10 min to 30 days ahead); X and Instagram publish from the local job runner at that time.",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          properties: { at: { type: "string", format: "date-time" } },
        },
      },
    },
    async (req) => posts.schedule(req.params.id, req.body?.at, req.principal),
  );

  app.post(
    "/posts/:id/publish-now",
    {
      schema: { tags: ["posts"], summary: "Publish an approved post immediately", params: idParam },
    },
    async (req) => posts.publishNow(req.params.id, req.principal),
  );

  app.post(
    "/posts/:id/cancel",
    {
      schema: {
        tags: ["posts"],
        summary: "Cancel: removes local jobs and deletes Meta natively scheduled posts",
        params: idParam,
      },
    },
    async (req) => posts.cancel(req.params.id, req.principal),
  );
}
