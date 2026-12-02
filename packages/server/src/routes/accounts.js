import { badRequest } from "../services/http-errors.js";
import { AGENT, accountSchema, idParam } from "./schemas.js";

export async function accountRoutes(app, { svc }) {
  const { connections, transfer } = svc;
  // Owner only (no AGENT config): agent keys and MCP tools can't move or share accounts.
  const targetBody = {
    type: "object",
    required: ["targetWorkspaceId"],
    additionalProperties: false,
    properties: { targetWorkspaceId: { type: "integer", minimum: 1 } },
  };

  app.get(
    "/accounts",
    {
      config: AGENT,
      schema: {
        tags: ["accounts"],
        summary: "Social accounts in the current workspace (no tokens)",
        querystring: {
          type: "object",
          properties: { includeDisconnected: { type: "boolean", default: false } },
        },
        response: { 200: { type: "array", items: accountSchema } },
      },
    },
    async (req) =>
      connections
        .listAccounts({ workspaceId: req.workspace.id })
        .filter((a) => req.query.includeDisconnected || a.status !== "disconnected"),
  );

  app.post(
    "/accounts/:id/health",
    {
      schema: {
        tags: ["accounts"],
        summary: "Check token validity and permissions with the provider",
        params: idParam,
      },
    },
    async (req) => connections.checkHealth(req.params.id),
  );

  app.post(
    "/accounts/:id/refresh",
    {
      schema: {
        tags: ["accounts"],
        summary: "Refresh the account's access token",
        params: idParam,
      },
    },
    async (req) => connections.refresh(req.params.id),
  );

  app.delete(
    "/accounts/:id",
    {
      schema: {
        tags: ["accounts"],
        summary:
          "Disconnect: revoke at the provider where supported and delete local tokens (history is kept)",
        description:
          "For an account shared with other workspaces this only removes it from the current workspace: tokens are " +
          "kept (and not revoked) for the others, and unpublished posts here drop it as a target.",
        params: idParam,
        querystring: { type: "object", properties: { revoke: { type: "boolean", default: true } } },
      },
    },
    async (req) =>
      transfer.removeFromWorkspace(
        req.params.id,
        req.workspace.id,
        { revoke: req.query.revoke },
        req.principal,
      ),
  );

  app.get(
    "/accounts/:id/transfer-preview",
    {
      schema: {
        tags: ["accounts"],
        summary: "Preview moving, duplicating or removing an account (owner only)",
        description:
          "What `POST /accounts/{id}/move`, `/duplicate` or `DELETE /accounts/{id}` would do from the current workspace: " +
          "`unpublishedPosts` (posts here that would lose this account as a target), `blockers` (why it can't happen), " +
          "`memberships` (every workspace the account is in) and, for duplicates, `costNote`.",
        params: idParam,
        querystring: {
          type: "object",
          required: ["mode"],
          properties: {
            mode: { type: "string", enum: ["move", "duplicate", "remove"] },
            targetWorkspaceId: { type: "integer", minimum: 1 },
          },
        },
      },
    },
    async (req) => {
      const { mode, targetWorkspaceId } = req.query;
      if (mode !== "remove" && !targetWorkspaceId)
        throw badRequest("targetWorkspaceId is required for move and duplicate");
      return transfer.preview(req.params.id, req.workspace.id, targetWorkspaceId ?? null, mode);
    },
  );

  app.post(
    "/accounts/:id/move",
    {
      schema: {
        tags: ["accounts"],
        summary: "Move an account to another workspace (owner only)",
        description:
          "Moves the account from the current workspace to `targetWorkspaceId` with its inbox, analytics, sync cursors, " +
          "budgets and settings. Unpublished posts in the current workspace drop this account as a target (a post left " +
          "with no targets goes back to Draft); published posts stay. 409 when the target already has this account or a " +
          "post targeting it is publishing or natively scheduled.",
        params: idParam,
        body: targetBody,
      },
    },
    async (req) =>
      transfer.move(req.params.id, req.workspace.id, req.body.targetWorkspaceId, req.principal),
  );

  app.post(
    "/accounts/:id/duplicate",
    {
      schema: {
        tags: ["accounts"],
        summary: "Use an account in another workspace too (owner only)",
        description:
          "Shares the account with `targetWorkspaceId`. Both workspaces use the same connection: one credential (token " +
          "refreshes and reconnects apply to both), one sync (no extra X pay-per-use reads) and one shared inbox and " +
          "analytics history. Posts and drafts stay per workspace. 409 when the target already has this account.",
        params: idParam,
        body: targetBody,
      },
    },
    async (req) =>
      transfer.duplicate(
        req.params.id,
        req.workspace.id,
        req.body.targetWorkspaceId,
        req.principal,
      ),
  );
}
