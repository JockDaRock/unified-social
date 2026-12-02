import { AGENT, errorSchema, idParam } from "./schemas.js";

const fields = {
  name: { type: "string", minLength: 1, maxLength: 120 },
  color: { type: "string", pattern: "^#[0-9a-fA-F]{6}$", description: "Chip color, e.g. #22d3ee" },
  startsOn: {
    type: ["string", "null"],
    pattern: "^(\\d{4}-\\d{2}-\\d{2})?$",
    description: "YYYY-MM-DD (optional)",
  },
  endsOn: {
    type: ["string", "null"],
    pattern: "^(\\d{4}-\\d{2}-\\d{2})?$",
    description: "YYYY-MM-DD (optional)",
  },
  brief: { type: "string", maxLength: 10000, description: "Goals, audience, messaging, hashtags" },
  status: { type: "string", enum: ["active", "archived"] },
};
const campaignSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    id: { type: "integer" },
    name: { type: "string" },
    color: { type: "string" },
    startsOn: { type: ["string", "null"] },
    endsOn: { type: ["string", "null"] },
    brief: { type: "string" },
    status: { type: "string" },
    counts: { type: "object", additionalProperties: true },
  },
};

/**
 * Campaigns (per workspace). Agents may list, read, create and update them (planning data);
 * deleting is owner-only. Posts join campaigns through `campaignIds` on POST/PATCH /v1/posts.
 */
export async function campaignRoutes(app, { svc }) {
  const { campaigns } = svc;

  app.get(
    "/campaigns",
    {
      config: AGENT,
      schema: {
        tags: ["campaigns"],
        summary: "List campaigns with post counts by stage",
        querystring: {
          type: "object",
          properties: { status: { type: "string", enum: ["active", "archived", "all"] } },
        },
        response: { 200: { type: "array", items: campaignSchema } },
      },
    },
    async (req) => campaigns.list({ workspaceId: req.workspace.id, status: req.query.status }),
  );

  app.get(
    "/campaigns/:id",
    {
      config: AGENT,
      schema: {
        tags: ["campaigns"],
        summary: "One campaign: brief, dates, counts and its posts",
        params: idParam,
      },
    },
    async (req) => campaigns.detail(req.params.id),
  );

  app.get(
    "/campaigns/:id/analytics",
    {
      config: AGENT,
      schema: {
        tags: ["campaigns"],
        summary:
          "Combined analytics of the campaign's published posts (views/impressions, engagements) per platform. A post in several campaigns counts fully in each.",
        params: idParam,
      },
    },
    async (req) => campaigns.analytics(req.params.id),
  );

  app.post(
    "/campaigns",
    {
      config: AGENT,
      schema: {
        tags: ["campaigns"],
        summary: "Create a campaign (agents included)",
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: fields,
        },
        response: { 201: campaignSchema, 400: errorSchema },
      },
    },
    async (req, reply) =>
      reply.code(201).send(campaigns.create(req.body, req.principal, req.workspace.id)),
  );

  app.patch(
    "/campaigns/:id",
    {
      config: AGENT,
      schema: {
        tags: ["campaigns"],
        summary: "Update a campaign (agents included)",
        params: idParam,
        body: { type: "object", additionalProperties: false, properties: fields },
        response: { 400: errorSchema },
      },
    },
    async (req) => campaigns.update(req.params.id, req.body, req.principal),
  );

  app.post(
    "/campaigns/:id/archive",
    {
      config: AGENT,
      schema: {
        tags: ["campaigns"],
        summary: "Archive a campaign (hidden from pickers; posts keep the link)",
        params: idParam,
      },
    },
    async (req) => campaigns.update(req.params.id, { status: "archived" }, req.principal),
  );

  app.post(
    "/campaigns/:id/unarchive",
    {
      config: AGENT,
      schema: {
        tags: ["campaigns"],
        summary: "Make an archived campaign active again",
        params: idParam,
      },
    },
    async (req) => campaigns.update(req.params.id, { status: "active" }, req.principal),
  );

  app.delete(
    "/campaigns/:id",
    {
      schema: {
        tags: ["campaigns"],
        summary: "Delete a campaign (owner only). Its posts stay; only the links are removed.",
        params: idParam,
      },
    },
    async (req) => campaigns.remove(req.params.id, req.principal),
  );
}
