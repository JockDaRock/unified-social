import crypto from "node:crypto";
import { permissions, password as pw } from "@unified-social/core";
import { HttpError, badRequest, notFound } from "./http-errors.js";

const { ROLE_LABELS, TOKEN_SCOPES, CAPABILITIES, WORKSPACE_ROLES, isWorkspaceRole, roleRank } =
  permissions;
/** Workspace roles an Admin may assign when inviting or changing people (not Admin itself). */
const ADMIN_ASSIGNABLE = ["viewer", "editor", "publisher"];
const { hashPassword, verifyPassword, passwordProblem, randomSecret, sha256 } = pw;

const SESSION_DAYS = 14;
const SESSION_IDLE_HOURS = 72;
const USER_LOCK_AFTER = 5;
const USER_LOCK_MINUTES = 15;
const INVITE_HOURS_DEFAULT = 72;
const TOKEN_PREFIX = "usp_";
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/i;
// A precomputed hash so a login for an unknown user costs the same as a real one.
let DUMMY_HASH = null;

const forbidden = (msg, code = "forbidden_role") => new HttpError(403, code, msg);

/**
 * Users, per-workspace roles, browser sessions, personal API tokens and invites.
 * Only hashes of sessions, tokens, invite codes and passwords are stored.
 */
export function createUsersService({ db, config, auditFn, now = () => new Date() }) {
  const iso = (d = now()) => new Date(d).toISOString();
  const later = (ms) => new Date(now().getTime() + ms).toISOString();
  const csrfKey = () =>
    crypto.createHmac("sha256", String(config.apiToken)).update("unified-social csrf v1").digest();
  /** CSRF token for a session: HMAC of the session token (nothing extra to store or leak). */
  const csrfFor = (sessionToken) =>
    crypto.createHmac("sha256", csrfKey()).update(sessionToken).digest("base64url");

  const userRow = (id) => db.prepare("SELECT * FROM users WHERE id = ?").get(Number(id)) ?? null;
  const byName = (name) =>
    db.prepare("SELECT * FROM users WHERE username = ?").get(String(name ?? "").trim()) ?? null;
  const owner = () => db.prepare("SELECT * FROM users WHERE is_owner = 1").get();
  const ownerId = () => owner()?.id ?? null;

  function view(u, { roles = true } = {}) {
    if (!u) return null;
    const deleted = Boolean(u.deleted_at);
    const display = deleted
      ? `Deleted user (${u.former_username || u.display_name || u.username})`
      : (u.is_owner && String(config.ownerName ?? "").trim()) || u.display_name || u.username;
    return {
      id: u.id,
      username: deleted ? null : u.username,
      formerUsername: deleted ? (u.former_username ?? null) : null,
      displayName: display,
      email: deleted ? null : (u.email ?? null),
      isOwner: Boolean(u.is_owner),
      // After 016 global_role is unused; only the owner is "global". Kept for older clients.
      globalRole: u.is_owner ? "owner" : null,
      status: deleted ? "deleted" : u.status,
      deletedAt: u.deleted_at ?? null,
      hasPassword: deleted ? false : Boolean(u.password_hash),
      lockedUntil: !deleted && u.locked_until && u.locked_until > iso() ? u.locked_until : null,
      createdAt: u.created_at,
      lastLoginAt: deleted ? null : u.last_login_at,
      ...(roles && !deleted ? { roles: rolesOf(u.id) } : deleted ? { roles: [] } : {}),
    };
  }

  /**
   * [{ workspaceId, workspaceName, role }]. Owner: every workspace (including ones created later,
   * since this is read live). Everyone else: their explicit assignments (Admin included).
   */
  function rolesOf(userId) {
    const u = userRow(userId);
    if (u?.is_owner)
      return db
        .prepare("SELECT id, name FROM workspaces ORDER BY id")
        .all()
        .map((w) => ({ workspaceId: w.id, workspaceName: w.name, role: "owner", global: true }));
    return db
      .prepare(
        "SELECT m.workspace_id AS workspaceId, w.name AS workspaceName, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY m.workspace_id",
      )
      .all(Number(userId));
  }

  /** The user's role in a workspace: "owner", a workspace role, or null. Read live every time. */
  function roleIn(userId, workspaceId) {
    const u = userRow(userId);
    if (!u || u.status !== "active" || u.deleted_at) return null;
    if (u.is_owner) return "owner";
    if (workspaceId == null) return null;
    return (
      db
        .prepare("SELECT role FROM workspace_members WHERE user_id = ? AND workspace_id = ?")
        .pluck()
        .get(Number(userId), Number(workspaceId)) ?? null
    );
  }

  const workspaceIdsOf = (userId) => rolesOf(userId).map((r) => r.workspaceId);

  // ---- passwords & login -------------------------------------------------------------------

  async function setPassword(userId, password, { actor = "system" } = {}) {
    const problem = passwordProblem(password);
    if (problem) throw badRequest(problem);
    const hash = await hashPassword(password);
    db.prepare(
      "UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?",
    ).run(hash, iso(), iso(), Number(userId));
    // A new password ends every other session.
    db.prepare(
      "UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
    ).run(iso(), Number(userId));
    auditFn({ actor, action: "user.password_set", resource: `user:${userId}`, workspaceId: null });
  }

  /**
   * Check a username + password. Throws 401 (generic) or 429 (locked). Every failure counts
   * toward the per-user lockout (5 in a row -> 15 minutes).
   */
  async function checkLogin(username, password) {
    DUMMY_HASH ??= await hashPassword(randomSecret(12));
    const u = byName(username);
    if (u?.locked_until && u.locked_until > iso()) {
      const mins = Math.ceil((Date.parse(u.locked_until) - now().getTime()) / 60_000);
      throw new HttpError(
        429,
        "locked_out",
        `Too many failed sign-in attempts for this account. Try again in ${mins} minute(s).`,
        { retryAfter: mins * 60 },
      );
    }
    const ok = await verifyPassword(String(password ?? ""), u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok || !u.password_hash || u.status !== "active") {
      if (u) {
        const fails = u.failed_logins + 1;
        db.prepare("UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?").run(
          fails >= USER_LOCK_AFTER ? 0 : fails,
          fails >= USER_LOCK_AFTER ? later(USER_LOCK_MINUTES * 60_000) : null,
          u.id,
        );
        auditFn({
          actor: `user:${u.username}`,
          action: fails >= USER_LOCK_AFTER ? "auth.locked_out" : "auth.login_failed",
          resource: `user:${u.id}`,
          workspaceId: null,
          userId: u.id,
        });
      }
      throw new HttpError(401, "invalid_login", "Wrong username or password.");
    }
    db.prepare("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?").run(u.id);
    return u;
  }

  function createSession(userId, { ip = null, userAgent = null, via = null } = {}) {
    const token = randomSecret(32);
    db.prepare(
      "INSERT INTO user_sessions (user_id, token_hash, csrf_hash, via, created_at, expires_at, last_seen_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      Number(userId),
      sha256(token),
      sha256(csrfFor(token)),
      via,
      iso(),
      later(SESSION_DAYS * 86400_000),
      iso(),
      ip,
      userAgent ? String(userAgent).slice(0, 200) : null,
    );
    db.prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(iso(), Number(userId));
    return { token, csrf: csrfFor(token) };
  }

  async function login(username, password, meta = {}) {
    const u = await checkLogin(username, password);
    const s = createSession(u.id, meta);
    auditFn({
      actor: u.is_owner ? "user" : `user:${u.username}`,
      action: "auth.login",
      resource: `user:${u.id}`,
      detail: { via: meta.via ?? null },
      workspaceId: null,
      userId: u.id,
    });
    return { ...s, user: view(u) };
  }

  /** The live session for a cookie value, or null (expired, idle, revoked or user disabled). */
  function sessionFor(token) {
    if (!token) return null;
    const s = db
      .prepare("SELECT * FROM user_sessions WHERE token_hash = ? AND revoked_at IS NULL")
      .get(sha256(token));
    if (!s) return null;
    const t = iso();
    const idle = s.last_seen_at && Date.parse(s.last_seen_at) + SESSION_IDLE_HOURS * 3600_000;
    if (s.expires_at <= t || (idle && idle < now().getTime())) return null;
    const u = userRow(s.user_id);
    if (!u || u.status !== "active" || u.deleted_at) return null;
    if (!s.last_seen_at || now().getTime() - Date.parse(s.last_seen_at) > 60_000)
      db.prepare("UPDATE user_sessions SET last_seen_at = ? WHERE id = ?").run(t, s.id);
    return { session: s, user: u, csrf: csrfFor(token) };
  }

  function logout(sessionId) {
    db.prepare("UPDATE user_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(
      iso(),
      Number(sessionId),
    );
  }

  // ---- personal tokens -----------------------------------------------------------------------

  function tokenView(t) {
    return {
      id: t.id,
      name: t.name,
      prefix: t.prefix,
      scopes: JSON.parse(t.scopes),
      workspaceId: t.workspace_id,
      workspaceIds: tokenWorkspaces(t),
      createdAt: t.created_at,
      expiresAt: t.expires_at,
      lastUsedAt: t.last_used_at,
      lastUsedIp: t.last_used_ip,
      revokedAt: t.revoked_at,
      status: t.revoked_at
        ? "revoked"
        : t.expires_at && t.expires_at <= iso()
          ? "expired"
          : "active",
    };
  }

  function cleanScopes(scopes) {
    const list = Array.isArray(scopes) && scopes.length ? scopes : ["full"];
    for (const s of list)
      if (!TOKEN_SCOPES[s] && !CAPABILITIES[s]) throw badRequest(`Unknown token scope "${s}".`);
    return [...new Set(list)];
  }

  /** A token's workspace restriction: array of ids, or null (all the user's workspaces). */
  function tokenWorkspaces(t) {
    if (t.workspace_ids) return JSON.parse(t.workspace_ids);
    return t.workspace_id != null ? [t.workspace_id] : null;
  }

  function createToken(
    userId,
    { name, scopes, workspaceId = null, workspaceIds = null, expiresInDays = 90 },
  ) {
    const clean = String(name ?? "").trim();
    if (!clean || clean.length > 60) throw badRequest("Give the token a name (1-60 characters).");
    let ids = workspaceIds?.length
      ? [...new Set(workspaceIds.map(Number))]
      : workspaceId != null
        ? [Number(workspaceId)]
        : null;
    for (const w of ids ?? [])
      if (!roleIn(userId, w))
        throw forbidden(`You don't have a role in workspace ${w}.`, "workspace_forbidden");
    if (ids) ids = ids.sort((a, b) => a - b);
    const days = expiresInDays == null ? null : Number(expiresInDays);
    if (days != null && (!Number.isFinite(days) || days < 1 || days > 366))
      throw badRequest("Expiry must be 1-366 days, or none.");
    const raw = TOKEN_PREFIX + randomSecret(32);
    const list = cleanScopes(scopes);
    const id = Number(
      db
        .prepare(
          "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes, workspace_id, workspace_ids, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          Number(userId),
          clean,
          sha256(raw),
          raw.slice(0, 10),
          JSON.stringify(list),
          ids?.length === 1 ? ids[0] : null,
          ids ? JSON.stringify(ids) : null,
          iso(),
          days == null ? null : later(days * 86400_000),
        ).lastInsertRowid,
    );
    auditFn({
      actor: actorOf(userId),
      action: "token.create",
      resource: `token:${id}`,
      detail: { name: clean, scopes: list, workspaceIds: ids },
      workspaceId: null,
    });
    return {
      token: raw,
      ...tokenView(db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(id)),
    };
  }

  const listTokens = (userId) =>
    db
      .prepare("SELECT * FROM api_tokens WHERE user_id = ? ORDER BY id DESC")
      .all(Number(userId))
      .map(tokenView);

  function revokeToken(userId, id, { any = false } = {}) {
    const t = db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(Number(id));
    if (!t || (!any && t.user_id !== Number(userId))) throw notFound(`Token ${id} not found`);
    if (!t.revoked_at)
      db.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ?").run(iso(), t.id);
    auditFn({
      actor: actorOf(userId),
      action: "token.revoke",
      resource: `token:${t.id}`,
      workspaceId: null,
    });
    return tokenView(db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(t.id));
  }

  /** A live personal token and its user, or null. Updates last-used (at most once a minute). */
  function tokenFor(raw, ip = null) {
    if (typeof raw !== "string" || !raw.startsWith(TOKEN_PREFIX)) return null;
    const t = db
      .prepare("SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL")
      .get(sha256(raw));
    if (!t || (t.expires_at && t.expires_at <= iso())) return null;
    const u = userRow(t.user_id);
    if (!u || u.status !== "active" || u.deleted_at) return null;
    if (!t.last_used_at || now().getTime() - Date.parse(t.last_used_at) > 60_000)
      db.prepare("UPDATE api_tokens SET last_used_at = ?, last_used_ip = ? WHERE id = ?").run(
        iso(),
        ip,
        t.id,
      );
    return { token: t, user: u, scopes: JSON.parse(t.scopes) };
  }

  // ---- members, invites, admin ---------------------------------------------------------------

  const actorOf = (userId) => {
    const u = userRow(userId);
    return !u ? "system" : u.is_owner ? "user" : `user:${u.username}`;
  };

  /** Can `byUserId` manage users in this workspace (Admin there, or the owner)? */
  function managesWorkspace(byUserId, workspaceId) {
    const r = roleIn(byUserId, workspaceId);
    return r === "owner" || r === "admin";
  }

  function assertManage(byUserId, workspaceId) {
    const r = roleIn(byUserId, workspaceId);
    if (r !== "owner" && r !== "admin")
      throw forbidden(
        r
          ? `Your role (${ROLE_LABELS[r]}) can't manage users and roles in workspace ${workspaceId}.`
          : `You don't have a role in workspace ${workspaceId}.`,
      );
  }

  /** Users with a role in the workspace (and the owner, who is above every workspace). */
  function membersOf(workspaceId) {
    const rows = db
      .prepare(
        "SELECT u.*, m.role AS ws_role FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.deleted_at IS NULL ORDER BY u.username",
      )
      .all(Number(workspaceId));
    return [
      { ...view(owner(), { roles: false }), role: "owner", global: true },
      ...rows.map((u) => ({ ...view(u, { roles: false }), role: u.ws_role })),
    ];
  }

  const allUsers = () =>
    db
      .prepare("SELECT * FROM users WHERE deleted_at IS NULL ORDER BY is_owner DESC, username")
      .all()
      .map((u) => view(u));

  /**
   * Validate [{workspaceId, role}]. Admins may assign Viewer/Editor/Publisher in workspaces they
   * administer; only the owner may assign Admin.
   */
  function cleanRoles(roles, byUserId, { allowEmpty = false } = {}) {
    if (!Array.isArray(roles) || (!roles.length && !allowEmpty))
      throw badRequest("Pick at least one workspace and role.");
    const out = new Map();
    const by = userRow(byUserId);
    for (const r of roles) {
      const wid = Number(r?.workspaceId);
      if (!db.prepare("SELECT 1 FROM workspaces WHERE id = ?").get(wid))
        throw badRequest(`Workspace ${r?.workspaceId} does not exist.`);
      if (!isWorkspaceRole(r?.role))
        throw badRequest(`Role must be one of ${WORKSPACE_ROLES.join(", ")}.`);
      assertManage(byUserId, wid);
      if (r.role === "admin" && !by?.is_owner)
        throw forbidden(
          "Only the owner can grant Admin. You can invite people as Viewer, Editor or Publisher in your workspaces.",
          "owner_only",
        );
      if (!by?.is_owner && !ADMIN_ASSIGNABLE.includes(r.role))
        throw forbidden(
          "Your role (Admin) can only assign Viewer, Editor or Publisher.",
          "owner_only",
        );
      out.set(wid, r.role);
    }
    return [...out].map(([workspaceId, role]) => ({ workspaceId, role }));
  }

  function createInvite(
    byUserId,
    { roles = [], note = null, expiresInHours = INVITE_HOURS_DEFAULT },
  ) {
    // globalRole from 015 is ignored: Admin is assigned per workspace now.
    const list = cleanRoles(roles, byUserId);
    const hours = Number(expiresInHours);
    if (!Number.isFinite(hours) || hours < 1 || hours > 24 * 14)
      throw badRequest("Invites expire after 1 hour to 14 days.");
    const code = randomSecret(18);
    const id = Number(
      db
        .prepare(
          "INSERT INTO user_invites (code_hash, kind, roles, note, created_by, created_at, expires_at) VALUES (?, 'invite', ?, ?, ?, ?, ?)",
        )
        .run(
          sha256(code),
          JSON.stringify(list),
          note ? String(note).slice(0, 120) : null,
          Number(byUserId),
          iso(),
          later(hours * 3600_000),
        ).lastInsertRowid,
    );
    for (const r of list)
      auditFn({
        actor: actorOf(byUserId),
        action: "user.invite_create",
        resource: `invite:${id}`,
        detail: { role: r.role, note },
        workspaceId: r.workspaceId,
      });
    return { code, ...inviteView(db.prepare("SELECT * FROM user_invites WHERE id = ?").get(id)) };
  }

  function inviteView(i) {
    return {
      id: i.id,
      kind: i.kind,
      roles: JSON.parse(i.roles).map((r) => ({
        ...r,
        workspaceName:
          db.prepare("SELECT name FROM workspaces WHERE id = ?").pluck().get(r.workspaceId) ?? null,
      })),
      note: i.note,
      createdAt: i.created_at,
      expiresAt: i.expires_at,
      usedAt: i.used_at,
      revokedAt: i.revoked_at,
      status: i.revoked_at
        ? "revoked"
        : i.used_at
          ? "used"
          : i.expires_at <= iso()
            ? "expired"
            : "pending",
    };
  }

  /** Invites the user may see: the owner sees all; an Admin those touching workspaces they admin. */
  function listInvites(byUserId) {
    return db
      .prepare("SELECT * FROM user_invites WHERE kind = 'invite' ORDER BY id DESC LIMIT 200")
      .all()
      .filter((i) => JSON.parse(i.roles).some((r) => managesWorkspace(byUserId, r.workspaceId)))
      .map(inviteView);
  }

  function revokeInvite(byUserId, id) {
    const i = db.prepare("SELECT * FROM user_invites WHERE id = ?").get(Number(id));
    if (!i || !JSON.parse(i.roles).every((r) => managesWorkspace(byUserId, r.workspaceId)))
      throw notFound(`Invite ${id} not found`);
    db.prepare("UPDATE user_invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(
      iso(),
      i.id,
    );
    auditFn({
      actor: actorOf(byUserId),
      action: "user.invite_revoke",
      resource: `invite:${i.id}`,
      workspaceId: null,
    });
    return inviteView(db.prepare("SELECT * FROM user_invites WHERE id = ?").get(i.id));
  }

  function liveInvite(code) {
    const i = db
      .prepare("SELECT * FROM user_invites WHERE code_hash = ?")
      .get(sha256(String(code ?? "")));
    if (!i || i.revoked_at || i.used_at || i.expires_at <= iso())
      throw new HttpError(
        410,
        "invite_invalid",
        "This invite link is invalid, expired or already used. Ask for a new one.",
      );
    return i;
  }

  const previewInvite = (code) => {
    const i = liveInvite(code);
    const v = inviteView(i);
    return {
      kind: v.kind,
      roles: v.roles.map((r) => ({ workspaceName: r.workspaceName, role: r.role })),
      expiresAt: v.expiresAt,
      username: i.user_id ? userRow(i.user_id)?.username : null,
    };
  };

  /**
   * Accept an invite: create the user (or, with `asUserId`, add the roles to that signed-in
   * user), or for a reset code set the new password. Returns the user.
   */
  async function acceptInvite(code, { username, displayName, password, asUserId = null }) {
    const i = liveInvite(code);
    let userId;
    if (i.kind === "reset") {
      userId = i.user_id;
      await setPassword(userId, password, { actor: actorOf(userId) });
    } else if (asUserId) {
      userId = Number(asUserId);
      if (userRow(userId)?.is_owner) throw badRequest("The owner already has every workspace.");
    } else {
      const name = String(username ?? "").trim();
      if (!USERNAME_RE.test(name))
        throw badRequest("Username: 2-32 letters, digits, dots, dashes or underscores.");
      if (byName(name)) throw new HttpError(409, "username_taken", "That username is taken.");
      const problem = passwordProblem(password);
      if (problem) throw badRequest(problem);
      const hash = await hashPassword(password);
      userId = Number(
        db
          .prepare(
            "INSERT INTO users (username, display_name, password_hash, created_at, updated_at, password_changed_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(
            name,
            String(displayName ?? "")
              .trim()
              .slice(0, 60) || name,
            hash,
            iso(),
            iso(),
            iso(),
          ).lastInsertRowid,
      );
      auditFn({
        actor: `user:${name}`,
        action: "user.create",
        resource: `user:${userId}`,
        detail: { invite: i.id },
        workspaceId: null,
        userId,
      });
    }
    db.transaction(() => {
      for (const r of JSON.parse(i.roles)) {
        if (!db.prepare("SELECT 1 FROM workspaces WHERE id = ?").get(r.workspaceId)) continue;
        upsertRole(userId, r.workspaceId, r.role, i.created_by);
        auditFn({
          actor: actorOf(userId),
          action: "user.role_set",
          resource: `user:${userId}`,
          detail: { role: r.role, via: `invite:${i.id}` },
          workspaceId: r.workspaceId,
          userId,
        });
      }
      db.prepare("UPDATE user_invites SET used_at = ?, used_by = ? WHERE id = ?").run(
        iso(),
        userId,
        i.id,
      );
    })();
    return view(userRow(userId));
  }

  function upsertRole(userId, workspaceId, role, byUserId) {
    db.prepare(
      `INSERT INTO workspace_members (user_id, workspace_id, role, added_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, workspace_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at`,
    ).run(Number(userId), Number(workspaceId), role, byUserId ?? null, iso(), iso());
  }

  /** Set (or with role null remove) a user's role in one workspace. Takes effect on the next request. */
  function setRole(byUserId, userId, workspaceId, role) {
    assertManage(byUserId, workspaceId);
    const u = userRow(userId);
    if (!u) throw notFound(`User ${userId} not found`);
    if (u.is_owner) throw forbidden("The owner's access can't be changed.", "owner_protected");
    if (role != null && !isWorkspaceRole(role))
      throw badRequest(`Role must be one of ${WORKSPACE_ROLES.join(", ")}.`);
    const by = userRow(byUserId);
    const current = roleIn(userId, workspaceId);
    // Only the owner grants or changes Admin (including removing Admin from a workspace).
    if ((role === "admin" || current === "admin") && !by?.is_owner)
      throw forbidden(
        "Only the owner can grant or change Admin. You can manage Viewer, Editor and Publisher in your workspaces.",
        "owner_only",
      );
    if (!by?.is_owner && role != null && !ADMIN_ASSIGNABLE.includes(role))
      throw forbidden(
        "Your role (Admin) can only assign Viewer, Editor or Publisher.",
        "owner_only",
      );
    if (
      Number(userId) === Number(byUserId) &&
      roleRank(role) < roleRank(roleIn(byUserId, workspaceId))
    )
      throw badRequest("You can't lower your own role. Ask another Admin or the owner.");
    if (role == null)
      db.prepare("DELETE FROM workspace_members WHERE user_id = ? AND workspace_id = ?").run(
        u.id,
        Number(workspaceId),
      );
    else upsertRole(u.id, workspaceId, role, byUserId);
    auditFn({
      actor: actorOf(byUserId),
      action: role == null ? "user.role_remove" : "user.role_set",
      resource: `user:${u.id}`,
      detail: { username: u.username, role },
      workspaceId: Number(workspaceId),
    });
    return view(userRow(u.id));
  }

  /** Owner only (route-guarded): disable or re-enable a user. Disabling ends sessions and tokens at once. */
  function setStatus(byUserId, userId, status) {
    const u = userRow(userId);
    if (!u || u.deleted_at) throw notFound(`User ${userId} not found`);
    if (u.is_owner) throw forbidden("The owner can't be disabled.", "owner_protected");
    db.prepare("UPDATE users SET status = ?, updated_at = ? WHERE id = ?").run(status, iso(), u.id);
    if (status === "disabled") {
      db.prepare(
        "UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      ).run(iso(), u.id);
      db.prepare(
        "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      ).run(iso(), u.id);
    }
    auditFn({
      actor: actorOf(byUserId),
      action: `user.${status === "disabled" ? "disable" : "enable"}`,
      resource: `user:${u.id}`,
      workspaceId: null,
    });
    return view(userRow(u.id));
  }

  /**
   * Owner only: soft-delete a user. Keeps the row (tombstone) so audit_events.user_id stays
   * valid; posts/campaigns (TEXT actors) are untouched. Frees the username for a later invite.
   * Revokes sessions and tokens, removes workspace memberships, and revokes pending invites they
   * created or that targeted them (password resets). Used invites are left for history
   * (created_by stays).
   */
  function deleteUser(byUserId, userId) {
    const u = userRow(userId);
    if (!u || u.deleted_at) throw notFound(`User ${userId} not found`);
    if (u.is_owner) throw forbidden("The owner account can't be deleted.", "owner_protected");
    if (Number(byUserId) === Number(userId)) throw badRequest("You can't delete your own account.");
    const when = iso();
    const former = u.username;
    db.transaction(() => {
      db.prepare(
        "UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      ).run(when, u.id);
      db.prepare(
        "UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
      ).run(when, u.id);
      db.prepare("DELETE FROM workspace_members WHERE user_id = ?").run(u.id);
      // Pending invites they created, and pending password-reset invites aimed at them.
      db.prepare(
        `UPDATE user_invites SET revoked_at = ? WHERE revoked_at IS NULL AND used_at IS NULL
         AND (created_by = ? OR user_id = ?)`,
      ).run(when, u.id, u.id);
      // Free the username (leading underscore is invalid for new sign-ups) and clear credentials.
      db.prepare(
        `UPDATE users SET username = ?, former_username = ?, display_name = ?, password_hash = NULL,
         email = NULL, status = 'disabled', deleted_at = ?, failed_logins = 0, locked_until = NULL,
         updated_at = ? WHERE id = ?`,
      ).run(`_deleted_${u.id}`, former, u.display_name || former, when, when, u.id);
    })();
    auditFn({
      actor: actorOf(byUserId),
      action: "user.delete",
      resource: `user:${u.id}`,
      detail: { formerUsername: former },
      workspaceId: null,
    });
    return view(userRow(u.id));
  }

  /** Owner only: a one-time password reset link for another user (24 hours). */
  function createReset(byUserId, userId) {
    const u = userRow(userId);
    if (!u || u.deleted_at) throw notFound(`User ${userId} not found`);
    const code = randomSecret(18);
    db.prepare(
      "INSERT INTO user_invites (code_hash, kind, user_id, roles, created_by, created_at, expires_at) VALUES (?, 'reset', ?, '[]', ?, ?, ?)",
    ).run(sha256(code), u.id, Number(byUserId), iso(), later(24 * 3600_000));
    auditFn({
      actor: actorOf(byUserId),
      action: "user.password_reset_link",
      resource: `user:${u.id}`,
      workspaceId: null,
    });
    return { code, expiresAt: later(24 * 3600_000) };
  }

  function updateOwnerProfile({ username, displayName }) {
    const o = owner();
    if (username != null) {
      const name = String(username).trim();
      if (!USERNAME_RE.test(name))
        throw badRequest("Username: 2-32 letters, digits, dots, dashes or underscores.");
      const other = byName(name);
      if (other && other.id !== o.id)
        throw new HttpError(409, "username_taken", "That username is taken.");
      db.prepare("UPDATE users SET username = ?, updated_at = ? WHERE id = ?").run(
        name,
        iso(),
        o.id,
      );
    }
    if (displayName != null)
      db.prepare("UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?").run(
        String(displayName).slice(0, 60),
        iso(),
        o.id,
      );
    return view(owner());
  }

  /** Recovery (CLI on the PC): unlock the owner and optionally set a new username/password. */
  async function recoverOwner({ username, password } = {}) {
    if (!owner())
      db.prepare(
        "INSERT INTO users (username, display_name, is_owner, created_at, updated_at) VALUES ('owner', 'Owner', 1, ?, ?)",
      ).run(iso(), iso());
    if (username) updateOwnerProfile({ username });
    db.prepare(
      "UPDATE users SET status = 'active', failed_logins = 0, locked_until = NULL WHERE id = ?",
    ).run(ownerId());
    if (password) await setPassword(ownerId(), password, { actor: "cli:recover" });
    auditFn({
      actor: "cli:recover",
      action: "user.owner_recover",
      resource: `user:${ownerId()}`,
      workspaceId: null,
      userId: ownerId(),
    });
    return view(owner());
  }

  return {
    ownerId,
    owner: () => view(owner()),
    get: (id) => view(userRow(id)),
    row: userRow,
    rolesOf,
    roleIn,
    workspaceIdsOf,
    login,
    sessionFor,
    logout,
    csrfFor,
    setPassword,
    checkLogin,
    createToken,
    listTokens,
    revokeToken,
    tokenFor,
    membersOf,
    allUsers,
    managesWorkspace,
    createInvite,
    listInvites,
    revokeInvite,
    previewInvite,
    acceptInvite,
    setRole,
    tokenWorkspaces,
    setStatus,
    deleteUser,
    createReset,
    updateOwnerProfile,
    recoverOwner,
    actorOf,
  };
}
