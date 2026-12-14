import { permissions } from "@unified-social/core";
import { sessionCookie } from "../auth.js";
import { HttpError, badRequest } from "../services/http-errors.js";
import { errorSchema } from "./schemas.js";
import { LOCAL_ONLY } from "./network.js";

const ROLE_ENUM = permissions.WORKSPACE_ROLES;
const roleItem = {
  type: "object",
  additionalProperties: false,
  required: ["workspaceId", "role"],
  properties: { workspaceId: { type: "integer" }, role: { type: "string", enum: ROLE_ENUM } },
};
const anyObj = { type: "object", additionalProperties: true };
const codeParam = {
  type: "object",
  required: ["code"],
  properties: { code: { type: "string", minLength: 8, maxLength: 80 } },
};
const uid = {
  type: "object",
  required: ["userId"],
  properties: {
    userId: { type: "integer" },
    workspaceId: { type: "integer" },
    id: { type: "integer" },
  },
};

/**
 * Sign-in, invites, users & roles and personal API tokens. Roles are per workspace (Viewer,
 * Editor, Publisher, Admin); the installation owner is above them all. Capabilities are checked
 * by the server for every route (route-caps.js) using core/permissions.js.
 */
export async function userRoutes(app, { svc }) {
  const { users } = svc;
  const limiter = svc.loginLimiter;
  const secure = (req) => req.protocol === "https" || req.via === "internet";
  const meta = (req) => ({
    ip: req.ip,
    userAgent: req.headers["user-agent"],
    via: req.via ?? "local",
  });
  const setSession = (req, reply, token) =>
    reply.header("set-cookie", sessionCookie(token, { secure: secure(req) }));
  const baseUrl = (req) =>
    req.server.listenerMode === "internet"
      ? req.server.uiUrl.href.replace(/\/+$/, "")
      : `${req.protocol}://${req.host ?? req.headers.host}`;
  const onlyPeople = (req) => {
    if (req.principal.kind === "token" || req.principal.kind === "agent")
      throw new HttpError(
        403,
        "use_dashboard",
        "Personal tokens and agent keys can't manage tokens or passwords. Sign in to the dashboard.",
      );
  };
  const loginGate = (req) => {
    const wait = limiter.retryAfter(req.ip);
    if (wait > 0)
      throw new HttpError(
        429,
        "locked_out",
        `Too many failed sign-in attempts from this address. Try again in ${Math.ceil(wait / 60)} minute(s).`,
        { retryAfter: wait },
      );
  };

  app.post(
    "/auth/login",
    {
      schema: {
        tags: ["auth"],
        summary:
          "Sign in with username + password. Sets an httpOnly, SameSite=Strict session cookie (Secure on HTTPS) and returns the CSRF token to send as X-CSRF-Token on writes. 5 failures lock the account for 15 minutes; 10 from one address lock that address.",
        security: [],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["username", "password"],
          properties: {
            username: { type: "string", maxLength: 64 },
            password: { type: "string", maxLength: 256 },
          },
        },
        response: { 200: anyObj, 401: errorSchema, 429: errorSchema },
      },
    },
    async (req, reply) => {
      loginGate(req);
      try {
        const r = await users.login(req.body.username, req.body.password, meta(req));
        setSession(req, reply, r.token);
        return { user: r.user, csrf: r.csrf };
      } catch (err) {
        if (err.statusCode === 401) limiter.fail(req.ip);
        throw err;
      }
    },
  );

  app.get(
    "/auth/session",
    {
      schema: {
        tags: ["auth"],
        summary:
          "The signed-in user and CSRF token for this browser session (401 when not signed in).",
        security: [],
        response: { 200: anyObj, 401: errorSchema },
      },
    },
    async (req, reply) => {
      const p = req.principal;
      if (!p || p.kind === "agent")
        return reply.code(401).send({ error: "no_session", message: "Not signed in." });
      return { user: users.get(p.userId), kind: p.kind, csrf: p.csrf ?? null, via: req.via };
    },
  );

  app.post(
    "/auth/logout",
    { schema: { tags: ["auth"], summary: "End this browser session", response: { 200: anyObj } } },
    async (req, reply) => {
      if (req.principal.sessionId) users.logout(req.principal.sessionId);
      setSession(req, reply, null);
      return { ok: true };
    },
  );

  app.get(
    "/auth/invites/:code",
    {
      schema: {
        tags: ["auth"],
        summary: "What an invite (or password reset) link grants, before accepting it",
        security: [],
        params: codeParam,
        response: { 200: anyObj, 410: errorSchema },
      },
    },
    async (req) => {
      loginGate(req);
      try {
        return users.previewInvite(req.params.code);
      } catch (err) {
        limiter.fail(req.ip);
        throw err;
      }
    },
  );

  app.post(
    "/auth/invites/:code/accept",
    {
      schema: {
        tags: ["auth"],
        summary:
          "Accept an invite: create your account (username, password) and sign in. Signed in already? Send only {} to add the invite's roles to your account. For a reset link, send the new password.",
        security: [],
        params: codeParam,
        body: {
          type: ["object", "null"],
          additionalProperties: false,
          properties: {
            username: { type: "string", maxLength: 64 },
            displayName: { type: "string", maxLength: 60 },
            password: { type: "string", maxLength: 256 },
          },
        },
        response: { 200: anyObj, 400: errorSchema, 409: errorSchema, 410: errorSchema },
      },
    },
    async (req, reply) => {
      loginGate(req);
      const b = req.body ?? {};
      const signedIn = req.principal?.kind === "session" && !b.username && !b.password;
      let user;
      try {
        user = await users.acceptInvite(req.params.code, {
          ...b,
          asUserId: signedIn ? req.principal.userId : null,
        });
      } catch (err) {
        if (err.statusCode === 410) limiter.fail(req.ip);
        throw err;
      }
      if (signedIn) return { user, csrf: req.principal.csrf };
      const s = users.login ? await users.login(user.username, b.password, meta(req)) : null;
      setSession(req, reply, s.token);
      return { user: s.user, csrf: s.csrf };
    },
  );

  // ---- me ----------------------------------------------------------------------------------

  const meView = (req) => {
    const p = req.principal;
    const access = req.access;
    return {
      user: p.userId ? users.get(p.userId) : null,
      kind: p.kind,
      via: req.via ?? "local",
      workspaceId: req.workspace?.id ?? null,
      role: access.role,
      roleLabel: permissions.ROLE_LABELS[access.role] ?? (p.kind === "agent" ? "Agent" : null),
      capabilities: access.caps ? [...access.caps].sort() : null,
      token: p.tokenId ? { id: p.tokenId, scopes: p.scopes } : null,
      csrf: p.csrf ?? null,
    };
  };

  app.get(
    "/me",
    {
      config: { agent: true },
      schema: {
        tags: ["auth"],
        summary:
          "Who you are, your role in the current workspace and its capabilities (the UI hides what you can't do; the server enforces it).",
        response: { 200: anyObj },
      },
    },
    async (req) => meView(req),
  );

  app.patch(
    "/me",
    {
      schema: {
        tags: ["auth"],
        summary: "Change your display name (owner: also the owner's sign-in username)",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            displayName: { type: "string", maxLength: 60 },
            username: { type: "string", maxLength: 32 },
          },
        },
        response: { 200: anyObj, 400: errorSchema },
      },
    },
    async (req) => {
      onlyPeople(req);
      const p = req.principal;
      if (p.role === "owner") return users.updateOwnerProfile(req.body);
      if (req.body.username) throw badRequest("Ask the owner to change your username.");
      svc.db
        .prepare("UPDATE users SET display_name = ? WHERE id = ?")
        .run(String(req.body.displayName ?? "").slice(0, 60), p.userId);
      return users.get(p.userId);
    },
  );

  app.put(
    "/me/password",
    {
      schema: {
        tags: ["auth"],
        summary:
          "Set or change your password (at least 10 characters). On the PC the owner can set one without the current password; everyone else needs the current one. Ends your other sessions.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["password"],
          properties: {
            current: { type: "string", maxLength: 256 },
            password: { type: "string", maxLength: 256 },
          },
        },
        response: { 200: anyObj, 400: errorSchema, 401: errorSchema },
      },
    },
    async (req, reply) => {
      onlyPeople(req);
      const p = req.principal;
      const u = users.row(p.userId);
      const ownerOnPc = p.role === "owner" && p.kind === "owner-token" && req.via === "local";
      if (u.password_hash && !ownerOnPc) {
        loginGate(req);
        try {
          await users.checkLogin(u.username, req.body.current ?? "");
        } catch (err) {
          if (err.statusCode === 401) limiter.fail(req.ip);
          throw new HttpError(
            err.statusCode,
            err.error,
            err.statusCode === 401 ? "Current password is wrong." : err.message,
          );
        }
      }
      await users.setPassword(p.userId, req.body.password, { actor: p.actor });
      if (p.kind === "session") {
        // setPassword ended every session, including this one: start a fresh one.
        const s = await users.login(u.username, req.body.password, meta(req));
        setSession(req, reply, s.token);
        return { ok: true, csrf: s.csrf };
      }
      return { ok: true };
    },
  );

  app.get(
    "/me/tokens",
    {
      schema: {
        tags: ["tokens"],
        summary: "Your personal API / MCP tokens (never the secret)",
        response: { 200: { type: "array", items: anyObj } },
      },
    },
    async (req) => {
      onlyPeople(req);
      return users.listTokens(req.principal.userId);
    },
  );

  app.post(
    "/me/tokens",
    {
      schema: {
        tags: ["tokens"],
        summary:
          "Create a personal token (shown once). scopes: presets full | read | analytics | drafting, or capability names. Effective access is scopes ∩ your CURRENT role on every request, so a token never grants more than you have. Optional workspaceId limits it to one workspace.",
        body: {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: {
            name: { type: "string", maxLength: 60 },
            scopes: { type: "array", items: { type: "string" }, maxItems: 40 },
            workspaceId: { type: ["integer", "null"] },
            workspaceIds: {
              type: ["array", "null"],
              items: { type: "integer" },
              maxItems: 100,
            },
            expiresInDays: { type: ["integer", "null"] },
          },
        },
        response: { 201: anyObj, 400: errorSchema },
      },
    },
    async (req, reply) => {
      onlyPeople(req);
      return reply.code(201).send(users.createToken(req.principal.userId, req.body));
    },
  );

  app.delete(
    "/me/tokens/:id",
    {
      schema: {
        tags: ["tokens"],
        summary: "Revoke one of your tokens (stops working at once)",
        params: { type: "object", required: ["id"], properties: { id: { type: "integer" } } },
        response: { 200: anyObj, 404: errorSchema },
      },
    },
    async (req) => {
      onlyPeople(req);
      return users.revokeToken(req.principal.userId, req.params.id);
    },
  );

  // ---- users & roles (Admin in the workspace, or the owner) -----------------------------------

  app.get(
    "/users",
    {
      schema: {
        tags: ["users"],
        summary:
          "Users with a role in the current workspace (Admin). The owner can pass all=true for every user with all their roles.",
        querystring: { type: "object", properties: { all: { type: "boolean" } } },
        response: { 200: anyObj },
      },
    },
    async (req) => {
      // Owner and (installation-wide) Admins see everyone, with all their assignments.
      const all = req.query.all && ["owner", "admin"].includes(req.access.role);
      return {
        workspaceId: req.workspace.id,
        users: all ? users.allUsers() : users.membersOf(req.workspace.id),
        roles: permissions.WORKSPACE_ROLES,
        workspaces: all
          ? svc.workspaces.list().map((w) => ({ id: w.id, name: w.name }))
          : undefined,
        assignableRoles:
          req.access.role === "owner"
            ? permissions.WORKSPACE_ROLES
            : ["viewer", "editor", "publisher"],
      };
    },
  );

  app.put(
    "/users/:userId/roles/:workspaceId",
    {
      schema: {
        tags: ["users"],
        summary:
          "Set a user's role in a workspace (role null removes them). Needs Admin in THAT workspace (or owner). Takes effect on their next request, tokens included.",
        params: uid,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["role"],
          properties: { role: { type: ["string", "null"], enum: [...ROLE_ENUM, null] } },
        },
        response: { 200: anyObj, 403: errorSchema },
      },
    },
    async (req) => {
      req.server.accessFor(req.principal, req.params.workspaceId).require("users.manage");
      return users.setRole(
        req.principal.userId,
        req.params.userId,
        req.params.workspaceId,
        req.body.role,
      );
    },
  );

  for (const [verb, status] of [
    ["disable", "disabled"],
    ["enable", "active"],
  ])
    app.post(
      `/users/:userId/${verb}`,
      {
        schema: {
          tags: ["users"],
          summary: `${verb === "disable" ? "Disable" : "Re-enable"} a user (owner). Disabling ends their sessions and tokens at once.`,
          params: uid,
          response: { 200: anyObj },
        },
      },
      async (req) => users.setStatus(req.principal.userId, req.params.userId, status),
    );

  app.delete(
    "/users/:userId",
    {
      schema: {
        tags: ["users"],
        summary:
          "Soft-delete a user (owner only). Ends sessions and tokens, removes workspace roles, revokes their pending invites. Posts, campaigns and audit entries stay; the username can be invited again. The owner account can't be deleted.",
        params: uid,
        response: { 200: anyObj, 403: errorSchema, 404: errorSchema },
      },
    },
    async (req) => users.deleteUser(req.principal.userId, req.params.userId),
  );

  app.post(
    "/users/:userId/password-reset",
    {
      config: LOCAL_ONLY,
      schema: {
        tags: ["users"],
        summary: "One-time password reset link for a user, valid 24 hours (owner, on the PC)",
        params: uid,
        response: { 200: anyObj },
      },
    },
    async (req) => {
      const r = users.createReset(req.principal.userId, req.params.userId);
      return { ...r, url: `${baseUrl(req)}/#/invite/${r.code}` };
    },
  );

  app.delete(
    "/users/:userId/tokens/:id",
    {
      schema: {
        tags: ["users"],
        summary: "Revoke another user's token (owner)",
        params: uid,
        response: { 200: anyObj },
      },
    },
    async (req) => users.revokeToken(req.params.userId, req.params.id, { any: true }),
  );

  app.get(
    "/invites",
    {
      schema: {
        tags: ["users"],
        summary: "Invites for workspaces you administer",
        response: { 200: { type: "array", items: anyObj } },
      },
    },
    async (req) => users.listInvites(req.principal.userId),
  );

  app.post(
    "/invites",
    {
      schema: {
        tags: ["users"],
        summary:
          "Create an invite link/code (Admin of each listed workspace, or owner). There is no open sign-up. Default: the current workspace. Expires after expiresInHours (default 72).",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            role: { type: "string", enum: ROLE_ENUM },
            roles: { type: "array", items: roleItem, maxItems: 50 },
            note: { type: "string", maxLength: 120 },
            expiresInHours: { type: "integer" },
          },
        },
        response: { 201: anyObj, 400: errorSchema, 403: errorSchema },
      },
    },
    async (req, reply) => {
      const b = req.body ?? {};
      const roles = b.roles?.length
        ? b.roles
        : [{ workspaceId: req.workspace.id, role: b.role ?? "viewer" }];
      for (const r of roles)
        req.server.accessFor(req.principal, r.workspaceId).require("users.manage");
      const inv = users.createInvite(req.principal.userId, { ...b, roles });
      return reply.code(201).send({ ...inv, url: `${baseUrl(req)}/#/invite/${inv.code}` });
    },
  );

  app.delete(
    "/invites/:id",
    {
      schema: {
        tags: ["users"],
        summary: "Revoke a pending invite",
        params: { type: "object", required: ["id"], properties: { id: { type: "integer" } } },
        response: { 200: anyObj },
      },
    },
    async (req) => users.revokeInvite(req.principal.userId, req.params.id),
  );
}
