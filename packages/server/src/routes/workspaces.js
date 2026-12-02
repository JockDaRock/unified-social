import { accountSchema, errorSchema } from "./schemas.js";
import { HttpError } from "../services/http-errors.js";

const wsParam = {
  type: "object",
  required: ["workspaceId"],
  properties: { workspaceId: { type: "integer", minimum: 1 } },
};
const workspaceSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    id: { type: "integer" },
    name: { type: "string" },
    color: { type: ["string", "null"] },
    createdAt: { type: "string" },
    accounts: { type: "integer", description: "Connected (not disconnected) accounts" },
    posts: { type: "integer" },
    current: { type: "boolean", description: "The workspace this request acts in" },
  },
};
const nameProp = { type: "string", minLength: 1, maxLength: 60 };
const colorProp = { type: ["string", "null"], pattern: "^#[0-9a-fA-F]{6}$" };

/**
 * Workspaces. The owner lists, creates, renames and deletes them and picks one per request with
 * the X-Unified-Social-Workspace header. An agent key sees only its own workspace.
 */
export async function workspaceRoutes(app, { svc }) {
  const { workspaces, connections } = svc;

  /** Agents may only name their own workspace. */
  const reachable = (req, id) => {
    if (req.principal.role === "agent" && id !== req.principal.workspaceId)
      throw new HttpError(
        403,
        "workspace_forbidden",
        `This agent key belongs to workspace ${req.principal.workspaceId}; each workspace has its own agent key.`,
      );
    if (req.principal.role === "user" && !svc.users.roleIn(req.principal.userId, id))
      throw new HttpError(
        403,
        "workspace_forbidden",
        `You don't have access to workspace ${id}. Ask its Admin or the owner for an invite.`,
      );
    return workspaces.get(id);
  };

  app.get(
    "/workspaces",
    {
      config: { agent: true, anyWorkspace: true },
      schema: {
        tags: ["workspaces"],
        summary:
          "Workspaces you can act in (owner: all of them; agent key: only its own). `current` marks the request's workspace.",
        response: { 200: { type: "array", items: workspaceSchema } },
      },
    },
    async (req) =>
      workspaces
        .list()
        .filter((w) =>
          req.principal.role === "owner"
            ? true
            : req.principal.role === "user"
              ? svc.users.roleIn(req.principal.userId, w.id) &&
                (!req.principal.tokenWorkspaceIds || req.principal.tokenWorkspaceIds.includes(w.id))
              : w.id === req.principal.workspaceId,
        )
        .map((w) =>
          req.principal.role === "user"
            ? { ...w, role: svc.users.roleIn(req.principal.userId, w.id) }
            : { ...w, role: req.principal.role === "owner" ? "owner" : "agent" },
        )
        .map((w) => ({ ...w, current: w.id === req.workspace?.id })),
  );

  app.post(
    "/workspaces",
    {
      config: { anyWorkspace: true },
      schema: {
        tags: ["workspaces"],
        summary: "Create a workspace (owner only). It starts empty and gets its own agent key.",
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: { name: nameProp, color: colorProp },
        },
        response: { 201: workspaceSchema, 400: errorSchema, 409: errorSchema },
      },
    },
    async (req, reply) => reply.code(201).send(workspaces.create(req.body, req.principal)),
  );

  app.get(
    "/workspaces/:workspaceId",
    {
      config: { agent: true, anyWorkspace: true },
      schema: { tags: ["workspaces"], summary: "One workspace", params: wsParam },
    },
    async (req) => reachable(req, req.params.workspaceId),
  );

  app.patch(
    "/workspaces/:workspaceId",
    {
      config: { anyWorkspace: true },
      schema: {
        tags: ["workspaces"],
        summary: "Rename or recolor a workspace (owner only)",
        params: wsParam,
        body: {
          type: "object",
          additionalProperties: false,
          properties: { name: nameProp, color: colorProp },
        },
        response: { 400: errorSchema, 409: errorSchema },
      },
    },
    async (req) => {
      reachable(req, req.params.workspaceId);
      req.server.accessFor(req.principal, req.params.workspaceId).require("workspace.settings");
      return workspaces.update(req.params.workspaceId, req.body, req.principal);
    },
  );

  app.delete(
    "/workspaces/:workspaceId",
    {
      config: { anyWorkspace: true },
      schema: {
        tags: ["workspaces"],
        summary:
          "Delete a workspace and all of its data (owner only). Its accounts are disconnected and their tokens deleted from the vault. Requires confirmName = the exact workspace name; the last workspace cannot be deleted. Developer apps are shared and kept.",
        params: wsParam,
        body: {
          type: "object",
          required: ["confirmName"],
          additionalProperties: false,
          properties: {
            confirmName: { type: "string" },
            revoke: {
              type: "boolean",
              default: true,
              description: "Revoke tokens at the provider where supported (X)",
            },
          },
        },
        response: { 400: errorSchema, 409: errorSchema },
      },
    },
    async (req) => workspaces.remove(req.params.workspaceId, req.body, req.principal),
  );

  app.get(
    "/workspaces/:workspaceId/accounts",
    {
      config: { agent: true, anyWorkspace: true },
      schema: {
        tags: ["workspaces"],
        summary: "Social accounts in one workspace (no tokens)",
        params: wsParam,
        querystring: {
          type: "object",
          properties: { includeDisconnected: { type: "boolean", default: false } },
        },
        response: { 200: { type: "array", items: accountSchema } },
      },
    },
    async (req) => {
      const w = reachable(req, req.params.workspaceId);
      return connections
        .listAccounts({ workspaceId: w.id })
        .filter((a) => req.query.includeDisconnected || a.status !== "disconnected");
    },
  );

  app.post(
    "/workspaces/:workspaceId/agent-key/rotate",
    {
      config: { anyWorkspace: true },
      schema: {
        tags: ["workspaces"],
        summary:
          "Replace the workspace's agent (MCP) key in config.json (owner only). The old key stops working at once; the MCP server picks up the new one on its next call.",
        params: wsParam,
      },
    },
    async (req) => workspaces.rotateAgentKey(req.params.workspaceId, req.principal),
  );
}
