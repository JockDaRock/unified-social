import { AGENT, errorSchema } from "./schemas.js";

const daysQuery = {
  type: "object",
  properties: {
    days: {
      type: "integer",
      minimum: 1,
      maximum: 3650,
      default: 30,
      description: "Period length in days, ending now (3650 = all time)",
    },
  },
};

/**
 * Analytics > By user (capability analytics.read: every workspace role, Viewer included; agent
 * keys too). Workspace scoping is the request's workspace, so users only see workspaces they're
 * assigned to and the owner sees all.
 */
export async function userAnalyticsRoutes(app, { svc }) {
  const { userAnalytics } = svc;

  app.get(
    "/analytics/users",
    {
      config: AGENT,
      schema: {
        tags: ["analytics"],
        summary:
          "Analytics by user: posts each person approved (approve = publish now / schedule) and how they performed",
        description:
          "One row per workspace member (and the owner), plus `Unknown` for posts whose approver isn't recorded. counts: approved (all posts they're responsible for in the period), published, scheduled, failed, held (approved, not published), cancelled, created (posts they drafted; workspace agent-key drafts count for the owner). Posts edited back to draft after approval count for nobody until re-approved. actions: publish now vs schedule; channels: dashboard / api / mcp. totals and platforms: views (impressions where reported), engagements and engagement rate from each publication's latest synced lifetime counts. A post is in the period by its first publication time, else when it was approved or scheduled.",
        querystring: daysQuery,
        response: { 400: errorSchema },
      },
    },
    async (req) => userAnalytics.byUser({ workspaceId: req.workspace.id, days: req.query.days }),
  );

  app.get(
    "/analytics/users/:userId",
    {
      config: AGENT,
      schema: {
        tags: ["analytics"],
        summary: "One user's posts and metrics (userId `unknown` for unattributed posts)",
        description:
          "Same figures as one row of GET /v1/analytics/users, plus every post in the period with its outcome, publish action, channel, who created it, and per-publication views and engagements (null until the platform's metrics are synced). 404 when the user has no role and no posts in this workspace.",
        params: {
          type: "object",
          required: ["userId"],
          properties: { userId: { type: "string", pattern: "^([1-9][0-9]{0,8}|unknown)$" } },
        },
        querystring: daysQuery,
        response: { 400: errorSchema, 404: errorSchema },
      },
    },
    async (req) =>
      userAnalytics.userDetail({
        workspaceId: req.workspace.id,
        userId: req.params.userId,
        days: req.query.days,
      }),
  );
}
