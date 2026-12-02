import { errorSchema } from "./schemas.js";
import { TONES } from "../services/assist.js";

const PLATFORMS = ["x", "facebook", "instagram", "linkedin", "youtube", "tiktok", "reddit"];
const R = { 400: errorSchema, 409: errorSchema, 502: errorSchema };

/**
 * Optional in-app AI helpers (owner only; 409 ai_disabled when AI is off). They only create
 * drafts or return text to the editor. Agents use their own AI and the MCP draft tools.
 */
export async function assistRoutes(app, { svc }) {
  const { assist } = svc;
  const route = (path, summary, properties, required, fn) =>
    app.post(
      path,
      {
        schema: {
          tags: ["ai"],
          summary,
          body: { type: "object", additionalProperties: false, required, properties },
          response: R,
        },
      },
      // Every helper acts inside the request's workspace.
      async (req) => fn(req.body ?? {}, { ...req.principal, workspaceId: req.workspace.id }),
    );

  route(
    "/ai/reply-suggestion",
    "Draft a reply to an inbox item (saved as a reply draft; you still approve & send)",
    {
      inboxItemId: { type: "integer", minimum: 1 },
      tone: { type: "string", enum: TONES, default: "Friendly" },
    },
    ["inboxItemId"],
    assist.suggestReply,
  );
  route(
    "/ai/classify-inbox",
    "Label open inbox items with sentiment, intent and priority",
    { ids: { type: "array", maxItems: 50, items: { type: "integer", minimum: 1 } } },
    [],
    assist.classifyInbox,
  );
  route(
    "/ai/adapt",
    "Adapt post text for each selected platform (returned to the editor, not saved)",
    {
      content: { type: "string", minLength: 1, maxLength: 10000 },
      platforms: {
        type: "array",
        minItems: 1,
        maxItems: 6,
        items: { type: "string", enum: PLATFORMS },
      },
    },
    ["content", "platforms"],
    assist.adapt,
  );
  route(
    "/ai/rewrite",
    "Rewrite post text (returned to the editor, not saved)",
    {
      content: { type: "string", minLength: 1, maxLength: 10000 },
      instruction: { type: "string", maxLength: 500 },
      platform: { type: "string", enum: PLATFORMS },
    },
    ["content"],
    assist.rewrite,
  );
  route(
    "/ai/ideas",
    "Generate post ideas into the AI Suggested column (never approved or scheduled)",
    {
      count: { type: "integer", minimum: 1, maximum: 5, default: 3 },
      topic: { type: "string", maxLength: 200 },
    },
    [],
    assist.ideas,
  );
  route(
    "/ai/analytics-summary",
    "Two-sentence summary of the analytics period",
    { days: { type: "integer", minimum: 1, maximum: 365, default: 30 } },
    [],
    assist.analyticsSummary,
  );
  route(
    "/ai/copilot",
    "Ask the Copilot a question about your workspace (answers only; it cannot act)",
    { question: { type: "string", minLength: 1, maxLength: 2000 } },
    ["question"],
    assist.copilot,
  );
}
