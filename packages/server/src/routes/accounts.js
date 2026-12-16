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

  app.patch(
    "/accounts/:id/settings",
    {
      schema: {
        tags: ["accounts"],
        summary: "Change an account's settings (TikTok posting mode)",
        description:
          "`tiktokPostMode`: `inbox` (default; publishing uploads a draft to the creator's TikTok inbox) or " +
          "`direct` (Direct Post to the profile; needs video.publish on the Login Kit sign-in) or `business` " +
          "(public post through the TikTok Accounts API; needs a TikTok Accounts API connection with video.publish). " +
          "A mode that isn't ready falls back to the inbox and the account's `tiktokPostMode.message` says why.",
        params: idParam,
        body: {
          type: "object",
          additionalProperties: false,
          properties: { tiktokPostMode: { type: "string", enum: ["inbox", "direct", "business"] } },
        },
        response: { 200: accountSchema },
      },
    },
    async (req) =>
      connections.updateAccountSettings(req.params.id, req.workspace.id, req.body ?? {}),
  );

  app.get(
    "/accounts/:id/tiktok/creator-info",
    {
      config: AGENT,
      schema: {
        tags: ["accounts"],
        summary:
          "TikTok creator info / post settings for Direct Post or Business API mode (calls TikTok)",
        description:
          "TikTok Query Creator Info for a Direct Post account: `nickname`, `username`, `avatarUrl` (expires after " +
          "about 2 hours), `privacyLevelOptions` (the only valid `options.tiktok.privacyLevel` values; there is no " +
          "default), `commentDisabled`/`duetDisabled`/`stitchDisabled` (settings the creator has turned off stay off) " +
          "and `maxVideoPostDurationSec`. Needs the video.publish scope. TikTok allows 20 calls per minute per account. " +
          "For an account in `business` mode this returns the Accounts API post settings (/business/video/settings/) " +
          'in the same shape, with `source: "business"` (no privacy choice: Business API posts are public).',
        params: idParam,
      },
    },
    async (req) => connections.tiktokCreatorInfo(req.params.id, req.workspace.id),
  );

  app.post(
    "/accounts/:id/tiktok/business-check",
    {
      schema: {
        tags: ["accounts"],
        summary: "Check the TikTok Accounts API grant's scopes (calls TikTok token_info)",
        description:
          "Calls /tt_user/token_info/get/ and stores the scopes, so the `business` posting mode knows whether " +
          "Video Publish (video.publish) was granted. Returns `{ scope, videoPublish, account }`.",
        params: idParam,
      },
    },
    async (req) => connections.tiktokBusinessCheck(req.params.id, req.workspace.id),
  );

  app.post(
    "/tiktok-business/url-property",
    {
      schema: {
        tags: ["accounts"],
        summary: "Add or check a TikTok URL property (the domain TikTok downloads videos from)",
        description:
          "Owner only. `action: add` registers the domain (`propertyType: 1`, verified with a DNS TXT record " +
          "holding the returned `signature`) or URL prefix (`propertyType: 2`, verified with a file named " +
          "`fileName` containing `signature` under the prefix). `action: verify` asks TikTok to check it " +
          "(`status` 1 = verified). Uses the TikTok for Business App ID and Secret.",
        body: {
          type: "object",
          required: ["action", "url", "propertyType"],
          additionalProperties: false,
          properties: {
            action: { type: "string", enum: ["add", "verify"] },
            url: { type: "string", minLength: 4, maxLength: 512 },
            propertyType: { type: "integer", enum: [1, 2] },
          },
        },
      },
    },
    async (req) => connections.tiktokUrlProperty(req.body),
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
