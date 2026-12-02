import * as EX from "@unified-social/core/example-data";
import { AGENT, idParam, errorSchema } from "./schemas.js";
import { badRequest, notFound } from "../services/http-errors.js";

/**
 * Trends and Influencers (services/discover.js). Data comes from Instagram hashtag search and
 * Business Discovery (free) and X search / user lookup (billed, opt-in per topic, capped).
 * Example data mode returns the mockup's data (flagged `example: true`) and changes nothing.
 *
 * Agents may read everything, add topics, trigger refreshes (X and Bright Data only run where the
 * owner turned them on), track creators, add ideas and reply suggestions, and turn them into
 * drafts or 'suggested' posts. Owner only: turning X or Bright Data on/off per topic or creator,
 * deleting, and in-app AI generation.
 */
const R = {
  400: errorSchema,
  402: errorSchema,
  403: errorSchema,
  404: errorSchema,
  409: errorSchema,
  429: errorSchema,
  502: errorSchema,
};
const PLATFORM_ENUM = ["instagram", "x", "tiktok", "linkedin", "facebook", "reddit"];
const ws = (req) => req.workspace.id;
const who = (req) => ({ ...req.principal, workspaceId: req.workspace.id });

const CAMPAIGN_IDS = {
  type: "array",
  maxItems: 50,
  items: { type: "integer", minimum: 1 },
  description: "Campaigns to add the post to (0..n)",
};

export async function discoverRoutes(app, { svc }) {
  const { config, discover } = svc;
  const demo = () => config.demoMode;
  const noDemo = () => {
    if (demo()) throw badRequest("Turn off Example data mode to change trends or influencers.");
  };

  app.get(
    "/trends",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Trending terms (momentum from stored snapshots), top posts and content ideas for a topic",
        querystring: {
          type: "object",
          properties: {
            topic: {
              type: "string",
              maxLength: 200,
              description: "Topic name or id (default: first)",
            },
            window: { type: "string", enum: ["24h", "7d", "30d"], default: "7d" },
          },
        },
      },
    },
    async (req) => {
      if (demo())
        return {
          example: true,
          configured: true,
          window: req.query.window,
          topics: EX.EXAMPLE_TOPICS.map((name, i) => ({ id: `ex${i}`, name, kind: "trend" })),
          trends: EX.EXAMPLE_TRENDS,
          posts: EX.EXAMPLE_TREND_POSTS,
          ideas: EX.EXAMPLE_IDEAS,
          sources: discover.sources(ws(req), null),
        };
      return discover.getTrends(ws(req), req.query);
    },
  );

  app.post(
    "/trends/refresh",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Refresh a topic or subject now (Instagram free; X only if turned on for it, within the spending cap). At most every 10 minutes.",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            topic: { type: "string", maxLength: 200 },
            kind: { type: "string", enum: ["trend", "influencer"], default: "trend" },
          },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      const t = discover.findTopic(ws(req), req.body?.kind ?? "trend", req.body?.topic);
      if (!t) throw badRequest("Add a topic first.");
      return discover.refreshTopic(t.id, { actor: req.principal.actor });
    },
  );

  app.get(
    "/trends/ideas",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary: "Stored content ideas (from in-app AI or agents) for a topic",
        querystring: { type: "object", properties: { topic: { type: "string", maxLength: 200 } } },
      },
    },
    async (req) => {
      if (demo()) return EX.EXAMPLE_IDEAS;
      const t = req.query.topic ? discover.findTopic(ws(req), "trend", req.query.topic) : null;
      return discover.listIdeas(ws(req), t?.id);
    },
  );

  const ideaBody = {
    type: "object",
    additionalProperties: false,
    required: ["title", "content"],
    properties: {
      topic: { type: "string", maxLength: 200 },
      term: { type: "string", maxLength: 200 },
      format: { type: "string", maxLength: 80 },
      title: { type: "string", minLength: 1, maxLength: 200 },
      hook: { type: "string", maxLength: 600 },
      content: { type: "string", minLength: 1, maxLength: 10000 },
      platforms: { type: "array", maxItems: 6, items: { type: "string", enum: PLATFORM_ENUM } },
    },
  };
  app.post(
    "/trends/ideas",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary: "Save a content idea for a topic",
        body: ideaBody,
        response: R,
      },
    },
    async (req, reply) => {
      noDemo();
      return reply.code(201).send(discover.addIdea(ws(req), req.body, req.principal));
    },
  );

  app.post(
    "/trends/ideas/generate",
    {
      schema: {
        tags: ["discover", "ai"],
        summary:
          "In-app AI: generate content ideas from a topic's trends (owner only; 409 ai_disabled when AI is off)",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            topic: { type: "string", maxLength: 200 },
            count: { type: "integer", minimum: 1, maximum: 6, default: 3 },
          },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      return discover.generateIdeas(ws(req), req.body ?? {}, who(req));
    },
  );

  app.post(
    "/trends/ideas/:id/send",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Send an idea to Publishing › AI Suggested (creates a 'suggested' post; nothing is published). Optional campaignIds adds the post to campaigns.",
        params: idParam,
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: { campaignIds: CAMPAIGN_IDS },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      return discover.sendIdea(req.params.id, req.principal, req.body ?? {});
    },
  );

  app.get(
    "/influencers",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary: "Creators found or tracked for a subject, ranked by relevance",
        querystring: {
          type: "object",
          properties: {
            subject: { type: "string", maxLength: 200 },
            platform: { type: "string", enum: PLATFORM_ENUM },
            minFollowers: { type: "integer", minimum: 0 },
            maxFollowers: { type: "integer", minimum: 0 },
          },
        },
      },
    },
    async (req) => {
      if (demo())
        return {
          example: true,
          configured: true,
          subjects: EX.EXAMPLE_SUBJECTS.map((name, i) => ({
            id: `ex${i}`,
            name,
            kind: "influencer",
          })),
          totalMatches: 148,
          influencers: EX.EXAMPLE_INFLUENCERS,
          recentPosts: EX.EXAMPLE_INFLUENCER_POSTS,
          why: EX.EXAMPLE_INFLUENCER_WHY,
          sources: [],
        };
      return discover.listInfluencers(ws(req), req.query);
    },
  );

  app.post(
    "/influencers/search",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Search for creators on a subject now (X search if turned on for the subject, billed; tracked Instagram creators refreshed for free), then list them",
        body: {
          type: "object",
          additionalProperties: false,
          properties: { subject: { type: "string", maxLength: 200 } },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      const t = discover.findTopic(ws(req), "influencer", req.body?.subject);
      if (!t) throw badRequest("Add a subject first.");
      const refresh = await discover.refreshTopic(t.id, { actor: req.principal.actor });
      return { refresh, ...discover.listInfluencers(ws(req), { subject: String(t.id) }) };
    },
  );

  app.post(
    "/influencers",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Track (save) a creator. Instagram: free Business Discovery (Business/Creator accounts). X: billed lookup; agents only for subjects with X turned on. TikTok / LinkedIn / Facebook: Bright Data (billed, by @username or public profile link; agents only for subjects with Bright Data on); the profile arrives when the background run finishes.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["platform", "handle"],
          properties: {
            platform: { type: "string", enum: PLATFORM_ENUM },
            handle: {
              type: "string",
              minLength: 1,
              maxLength: 300,
              description: "@username, or a public profile link for Bright Data platforms",
            },
            subject: { type: "string", maxLength: 200 },
          },
        },
        response: R,
      },
    },
    async (req, reply) => {
      noDemo();
      return reply.code(201).send(await discover.addInfluencer(ws(req), req.body, req.principal));
    },
  );

  app.get(
    "/influencers/:id",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary: "One creator with recent posts and suggested engagement replies",
        params: idParam,
      },
    },
    async (req) => discover.getInfluencer(req.params.id),
  );

  app.patch(
    "/influencers/:id",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary: "Track or untrack a creator",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["tracked"],
          properties: { tracked: { type: "boolean" } },
        },
      },
    },
    async (req) => discover.setTracked(req.params.id, req.body.tracked, req.principal),
  );

  app.put(
    "/influencers/:id/brightdata",
    {
      schema: {
        tags: ["discover", "brightdata"],
        summary:
          "Turn daily Bright Data refresh on or off for a TikTok / LinkedIn / Facebook creator (owner only; billed per record)",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["enabled"],
          properties: { enabled: { type: "boolean" } },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      return discover.setInfluencerBd(req.params.id, req.body.enabled, req.principal);
    },
  );

  app.get(
    "/brightdata/estimate",
    {
      config: AGENT,
      schema: {
        tags: ["discover", "brightdata"],
        summary: "Bright Data cost estimate for tracking one creator on a platform",
        querystring: {
          type: "object",
          required: ["platform"],
          properties: { platform: { type: "string", enum: ["tiktok", "linkedin", "facebook"] } },
        },
      },
    },
    async (req) => discover.creatorEstimate(req.query.platform),
  );

  app.get(
    "/brightdata/runs",
    {
      config: AGENT,
      schema: {
        tags: ["discover", "brightdata"],
        summary: "Bright Data runs in this workspace (newest first): status, records and cost",
        querystring: {
          type: "object",
          properties: {
            topicId: { type: "integer", minimum: 1 },
            influencerId: { type: "integer", minimum: 1 },
            active: { type: "boolean" },
            limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
          },
        },
      },
    },
    async (req) => svc.brightdata.listRuns(ws(req), req.query),
  );

  app.delete(
    "/influencers/:id",
    {
      schema: {
        tags: ["discover"],
        summary: "Remove a creator and their stored posts",
        params: idParam,
      },
    },
    async (req) => discover.deleteInfluencer(req.params.id, req.principal),
  );

  app.post(
    "/influencers/:id/refresh",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Re-read a creator's recent posts (Instagram free; X billed, agents only for subjects with X on; Bright Data billed, at most every refreshHours, agents only where the owner turned it on)",
        params: idParam,
        response: R,
      },
    },
    async (req) => {
      noDemo();
      return discover.refreshInfluencer(req.params.id, req.principal);
    },
  );

  app.post(
    "/influencers/:id/replies/suggest",
    {
      schema: {
        tags: ["discover", "ai"],
        summary:
          "In-app AI: suggest engagement replies for a creator's latest posts (owner only; drafts only)",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            tone: { type: "string", maxLength: 40 },
            max: { type: "integer", minimum: 1, maximum: 6, default: 3 },
          },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      return discover.suggestReplies(req.params.id, req.body ?? {}, who(req));
    },
  );

  app.post(
    "/influencer-posts/:id/replies",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Save a suggested engagement reply for a creator's post (draft only; nothing is sent)",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["text"],
          properties: {
            text: { type: "string", minLength: 1, maxLength: 5000 },
            campaignIds: CAMPAIGN_IDS,
          },
        },
        response: R,
      },
    },
    async (req, reply) => {
      noDemo();
      return reply
        .code(201)
        .send(discover.addSuggestion(req.params.id, req.body.text, req.principal));
    },
  );

  app.post(
    "/engagement-suggestions/:id/queue",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Queue a suggested reply: saves it as a draft post in Publishing with a link to the creator's post. Nothing is sent; you reply from the platform.",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            text: { type: "string", minLength: 1, maxLength: 5000 },
            campaignIds: CAMPAIGN_IDS,
          },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      return discover.queueSuggestion(req.params.id, req.body ?? {}, req.principal);
    },
  );

  app.get(
    "/topics",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary:
          "Topics (Trends) and subjects (Influencers) you follow, with source settings and X cost estimates",
        querystring: {
          type: "object",
          properties: { kind: { type: "string", enum: ["trend", "influencer"], default: "trend" } },
        },
      },
    },
    async (req) => discover.listTopics(req.query.kind, ws(req)),
  );

  app.post(
    "/topics",
    {
      config: AGENT,
      schema: {
        tags: ["discover"],
        summary: "Follow a topic or hashtag (X search stays off until the owner turns it on)",
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 120 },
            kind: { type: "string", enum: ["trend", "influencer"], default: "trend" },
            keywords: { type: "array", maxItems: 50, items: { type: "string", maxLength: 120 } },
          },
        },
        response: { 400: errorSchema },
      },
    },
    async (req, reply) => {
      return reply.code(201).send(discover.createTopic(ws(req), req.body, req.principal));
    },
  );

  app.patch(
    "/topics/:id",
    {
      schema: {
        tags: ["discover"],
        summary:
          "Change a topic: name, keywords, and which sources run (X and Bright Data are billed; owner only)",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 120 },
            keywords: { type: "array", maxItems: 50, items: { type: "string", maxLength: 120 } },
            xEnabled: { type: "boolean" },
            igEnabled: { type: "boolean" },
            bdEnabled: { type: "boolean" },
          },
        },
        response: R,
      },
    },
    async (req) => {
      noDemo();
      return discover.updateTopic(req.params.id, req.body, req.principal);
    },
  );

  app.delete(
    "/topics/:id",
    { schema: { tags: ["discover"], summary: "Unfollow a topic", params: idParam } },
    async (req) => {
      const r = svc.db
        .prepare("DELETE FROM topics WHERE id = ? AND workspace_id = ?")
        .run(req.params.id, req.workspace.id);
      if (!r.changes) throw notFound(`Topic ${req.params.id} not found`);
      svc.audit({
        actor: req.principal.actor,
        action: "topic.delete",
        resource: `topic:${req.params.id}`,
        workspaceId: req.workspace.id,
      });
      return { ok: true };
    },
  );
}
