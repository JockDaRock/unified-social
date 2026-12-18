import { AGENT } from "./schemas.js";

const pageSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    type: {
      type: "string",
      description: "organization (Pages). People mentions are not supported yet.",
    },
    urn: { type: "string", description: "urn:li:organization:<id>; use it in mentions" },
    name: {
      type: "string",
      description: "Exact Page name; the mention text must be this or @ + this",
    },
    vanity: { type: ["string", "null"] },
    url: { type: ["string", "null"] },
    organizationType: { type: ["string", "null"] },
    insertText: {
      type: "string",
      description: "Text to put in the post or reply for this mention",
    },
    mention: { type: "object", additionalProperties: true },
  },
};

export async function mentionRoutes(app, { svc }) {
  const { mentions } = svc;

  app.get(
    "/linkedin/mentions/lookup",
    {
      config: AGENT,
      schema: {
        tags: ["linkedin"],
        summary: "Resolve a LinkedIn Page to mention (read-only; one LinkedIn call)",
        description:
          "Looks up a LinkedIn Page (company, showcase or school) from its URL (linkedin.com/company/<name>, /showcase/<name>, /school/<name>), vanity name, numeric id or urn:li:organization:<id>, using a connected LinkedIn account's token. Returns the urn and the exact Page name needed for a mention. Person profiles are refused: mentioning people isn't supported yet. LinkedIn doesn't allow searching Pages by name, so pass a URL or vanity name. The Page is remembered for this workspace (see /linkedin/mentions/recent).",
        querystring: {
          type: "object",
          required: ["q"],
          properties: {
            q: {
              type: "string",
              minLength: 1,
              maxLength: 500,
              description: "Page URL, vanity name or URN",
            },
            accountId: {
              type: "integer",
              minimum: 1,
              description:
                "LinkedIn account whose token is used (default: a connected LinkedIn Page in this workspace)",
            },
          },
        },
        response: { 200: pageSchema },
      },
    },
    async (req) =>
      mentions.lookup({ query: req.query.q, accountId: req.query.accountId }, req.workspace.id),
  );

  app.get(
    "/linkedin/mentions/recent",
    {
      config: AGENT,
      schema: {
        tags: ["linkedin"],
        summary: "LinkedIn Pages looked up or mentioned recently in this workspace",
        querystring: {
          type: "object",
          properties: { limit: { type: "integer", minimum: 1, maximum: 50 } },
        },
        response: { 200: { type: "array", items: pageSchema } },
      },
    },
    async (req) => mentions.recent(req.workspace.id, { limit: req.query.limit }),
  );
}
