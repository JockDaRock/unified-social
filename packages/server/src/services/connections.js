import crypto from "node:crypto";
import {
  createPkcePair,
  randomState,
  getProvider,
  tiktokDirect,
  tiktokBusinessPublish,
} from "@unified-social/providers";
import { badRequest, conflict, notFound, HttpError } from "./http-errors.js";

const STATE_TTL_MS = 10 * 60_000;
const DISCOVERY_TTL_MS = 30 * 60_000;
const iso = (d) => new Date(d).toISOString();

/**
 * OAuth flows, discovered-account selection and connected-account lifecycle.
 * Tokens are stored only in the vault; rows hold secret references.
 */
export function createConnectionsService({
  db,
  vault,
  connectors,
  apps,
  http,
  now,
  auditFn,
  baseUrl,
  publicOrigin = () => null,
  publicRedirectUriFor = () => null,
  usage,
  quota,
  config,
}) {
  const spendFor = (provider, accountId) => usage?.spendFor(provider, accountId);
  // workspaceId undefined = inferred from the resource ("account:3"); connector events pass it.
  const audit = (action, resource, detail, workspaceId) =>
    auditFn({ actor: "user", action, resource, detail, workspaceId });

  function connectorFor(id) {
    const c = connectors.get(id);
    if (!c) throw notFound(`Unknown connector ${id}`);
    return c;
  }

  function requireApp(id) {
    const app = apps.getApp(id);
    if (!app?.clientId) throw badRequest(`Save your ${connectorFor(id).name} developer app first.`);
    return app;
  }

  // ---- OAuth start / callback -------------------------------------------------------------

  /**
   * @param {string} id connector  @param {number} workspaceId where the accounts will land
   * @param {{ viaPublic?: boolean }} [o] started from the internet-mode address: the platform
   *   returns to the public redirect URI (https://<publicUrl>/oauth/<id>/callback) instead of
   *   the loopback one. Refused for platforms that only accept loopback (TikTok desktop).
   */
  function startOAuth(id, workspaceId = 1, opts = {}) {
    let { viaPublic = false, accountId = null } = opts;
    const c = connectorFor(id);
    let publicUri = viaPublic ? publicRedirectUriFor(id) : null;
    // publicOnly connectors (TikTok Accounts API) must use the public https redirect,
    // even if the user started the flow on 127.0.0.1.
    if (c.redirect?.publicOnly) {
      publicUri = publicRedirectUriFor(id);
      if (!publicUri)
        throw new HttpError(
          403,
          "public_redirect_required",
          `${c.name} only accepts a public HTTPS redirect (https, trailing slash, no port). Connect it from your internet address (https://social.example.com), not from 127.0.0.1.`,
        );
    } else if (viaPublic && !publicUri)
      throw new HttpError(
        403,
        "pc_only",
        `${c.name} only accepts a 127.0.0.1 redirect, so connect it through an SSH tunnel to the server (ssh -L 4777:127.0.0.1:4777 …) and open http://127.0.0.1:4777.`,
      );
    if (!c.authorizeUrl)
      throw new HttpError(501, "not_implemented", `${c.name} OAuth is not implemented`);
    let reconnect = null;
    if (accountId != null) {
      reconnect = getAccountRow(accountId);
      if (reconnect.status === "disconnected")
        throw badRequest(`Account ${accountId} is disconnected. Connect it again from Setup.`);
      if (connectorIdOf(reconnect) !== id)
        throw badRequest(`Account ${accountId} is not a ${c.name} account.`);
      if (!isMember(reconnect.id, workspaceId))
        throw badRequest(
          `Account ${accountId} is not in this workspace. Open the workspace that holds it and reconnect from there.`,
        );
    }
    const app = requireApp(id);
    const errors =
      c.validateApp?.({
        clientId: app.clientId,
        hasSecret: Boolean(app.clientSecret),
        extra: app.extra,
      }) ?? [];
    if (errors.length) throw badRequest(errors.join(" "));
    const state = randomState();
    const pkce = c.usesPkce ? createPkcePair() : null;
    const redirectUri = publicUri ?? apps.publicView(id).redirectUri;
    const t = now();
    db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").run(iso(t));
    db.prepare(
      "INSERT INTO oauth_states (state, platform, code_verifier, redirect_uri, created_at, expires_at, workspace_id, account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      state,
      id,
      pkce?.verifier ?? null,
      redirectUri,
      iso(t),
      iso(t.getTime() + STATE_TTL_MS),
      workspaceId,
      reconnect?.id ?? null,
    );
    const url = c.authorizeUrl({ app, redirectUri, state, pkce });
    audit(
      reconnect ? "oauth.reconnect_start" : "oauth.start",
      reconnect ? `account:${reconnect.id}` : `connector:${id}`,
      { redirectUri, ...(reconnect ? { accountId: reconnect.id } : {}) },
      workspaceId,
    );
    return { authorizeUrl: url, redirectUri, state, expiresInSec: STATE_TTL_MS / 1000 };
  }

  /** Consume a state exactly once. */
  function takeState(id, state) {
    if (!state) throw badRequest("Missing OAuth state");
    const row = db
      .prepare("SELECT * FROM oauth_states WHERE state = ? AND platform = ?")
      .get(state, id);
    if (!row) throw badRequest("Unknown or already-used OAuth state. Start the connection again.");
    db.prepare("DELETE FROM oauth_states WHERE state = ?").run(state);
    if (row.expires_at < iso(now()))
      throw badRequest("OAuth state expired. Start the connection again.");
    return row;
  }

  /** True when a stored redirect URI is this install's public (internet-mode) one. */
  const isPublicRedirect = (uri) => {
    const origin = publicOrigin();
    return Boolean(origin && typeof uri === "string" && uri.startsWith(`${origin}/`));
  };

  /** @param {{ viaPublic?: boolean }} [o] the callback arrived on the internet-mode listener */
  async function handleCallback(id, query, { viaPublic = false } = {}) {
    const c = connectorFor(id);
    const st = takeState(id, query.state);
    const statePublic = isPublicRedirect(st.redirect_uri);
    // A sign-in finishes on the address it was started from (public or loopback), never across.
    if (statePublic !== viaPublic)
      throw badRequest(
        "This sign-in was started on a different Unified Social address. Start the connection again from this page.",
      );
    if (query.error) {
      audit(
        "oauth.denied",
        `connector:${id}`,
        { error: query.error, reason: query.error_reason ?? null },
        st.workspace_id,
      );
      throw badRequest(
        `Authorization was not granted: ${query.error_description ?? query.error_reason ?? query.error}`,
      );
    }
    const code = c.callbackCode?.(query) || query.auth_code || query.code;
    if (!code) throw badRequest("Missing authorization code");
    const app = requireApp(id);
    const result = await c.exchange({
      app,
      redirectUri: st.redirect_uri,
      code,
      codeVerifier: st.code_verifier,
      http,
      spend: spendFor(id, null),
    });
    const saved = st.account_id
      ? finishReconnect(id, st, result)
      : saveDiscovery(id, result, st.workspace_id);
    if (statePublic && saved.redirectTo.startsWith(baseUrl()))
      saved.redirectTo = publicOrigin() + saved.redirectTo.slice(baseUrl().length);
    return saved;
  }

  /**
   * Fallback when the browser can't load the local redirect (e.g. the https certificate warning
   * was dismissed): the user pastes the address it was sent to. It must be this connector's
   * redirect URI (same origin and path) and carry a state we issued, exactly like the callback.
   */
  async function finishFromRedirectUrl(id, pasted, { viaPublic = false } = {}) {
    const c = connectorFor(id);
    if (!c.supportsPastedRedirect)
      throw badRequest(`${c.name} does not support pasting the redirected URL`);
    let u;
    try {
      u = new URL(String(pasted).trim());
    } catch {
      throw badRequest("That is not a URL. Copy the whole address from the browser's address bar.");
    }
    let publicUri = viaPublic ? publicRedirectUriFor(id) : null;
    if (c.redirect?.publicOnly) {
      publicUri = publicRedirectUriFor(id);
      if (!publicUri)
        throw new HttpError(
          403,
          "public_redirect_required",
          `${c.name} sign-ins finish on your public HTTPS address only.`,
        );
    } else if (viaPublic && !publicUri)
      throw new HttpError(403, "pc_only", `${c.name} sign-ins finish on 127.0.0.1 only.`);
    const expected = new URL(publicUri ?? apps.publicView(id).redirectUri);
    const norm = (path) => path.replace(/\/+$/, "") || "/";
    const sameTarget = publicUri
      ? u.origin === expected.origin && norm(u.pathname) === norm(expected.pathname)
      : norm(u.pathname) === norm(expected.pathname) &&
        u.port === expected.port &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (!sameTarget)
      throw badRequest(
        `Paste the address that starts with ${expected.origin}${expected.pathname}.`,
      );
    const query = Object.fromEntries(u.searchParams.entries());
    if (!query.code && u.hash.includes("code=")) {
      // Defensive: some browsers keep "#_" attached; the code itself is in the query.
      Object.assign(query, Object.fromEntries(new URLSearchParams(u.hash.slice(1)).entries()));
    }
    return handleCallback(id, query, { viaPublic });
  }

  /** Meta fallback: paste a user token (e.g. from Graph API Explorer) instead of the redirect flow. */
  async function fromPastedToken(id, token, workspaceId = 1) {
    const c = connectorFor(id);
    if (!c.fromPastedToken) throw badRequest(`${c.name} does not support pasted tokens`);
    if (!token || typeof token !== "string") throw badRequest("token is required");
    const app = requireApp(id);
    const result = await c.fromPastedToken({ app, token: token.trim(), http });
    return saveDiscovery(id, result, workspaceId);
  }

  /**
   * Where a discovered account already lives. One platform account (Page, IG account, X user)
   * has one row; it is connected in its home workspace and in any workspace it was duplicated
   * to (account_workspaces). Reconnecting it in any of those updates the existing row, so the
   * new tokens apply in every workspace.
   */
  function placementOf(platform, externalId, workspaceId) {
    const r = db
      .prepare(
        `SELECT a.id, a.status, a.workspace_id, w.name AS workspace_name FROM social_accounts a
         LEFT JOIN workspaces w ON w.id = a.workspace_id WHERE a.platform = ? AND a.external_id = ?`,
      )
      .get(platform, externalId);
    if (!r || r.status === "disconnected")
      return { alreadyConnected: false, connectedElsewhere: null, existing: r ?? null };
    if (isMember(r.id, workspaceId))
      return { alreadyConnected: true, connectedElsewhere: null, existing: r };
    return {
      alreadyConnected: false,
      connectedElsewhere: { workspaceId: r.workspace_id, workspaceName: r.workspace_name },
      existing: r,
    };
  }

  /** Is the account visible in this workspace (home or shared into it)? */
  function isMember(accountId, workspaceId) {
    if (workspaceId == null) return false;
    return Boolean(
      db
        .prepare("SELECT 1 FROM account_members WHERE account_id = ? AND workspace_id = ?")
        .get(Number(accountId), Number(workspaceId)),
    );
  }

  /** Every workspace the account is in, home first. */
  function memberships(accountId) {
    return db
      .prepare(
        `SELECT m.workspace_id AS workspaceId, w.name AS name, m.is_home AS home FROM account_members m
         LEFT JOIN workspaces w ON w.id = m.workspace_id WHERE m.account_id = ?
         ORDER BY m.is_home DESC, m.workspace_id`,
      )
      .all(Number(accountId))
      .map((m) => ({ workspaceId: m.workspaceId, name: m.name, home: m.home === 1 }));
  }

  function saveDiscovery(id, result, workspaceId = 1) {
    const accounts = result.accounts ?? [];
    const did = crypto.randomUUID();
    const ref = vault.put(JSON.stringify(accounts));
    const summary = accounts.map(({ tokens: _t, ...rest }, i) => ({ index: i, ...rest }));
    const t = now();
    // Expire old discoveries and their secrets.
    for (const old of db
      .prepare("SELECT id, secret_ref FROM oauth_discoveries WHERE expires_at < ?")
      .all(iso(t))) {
      db.prepare("DELETE FROM oauth_discoveries WHERE id = ?").run(old.id);
      vault.delete(old.secret_ref);
    }
    db.prepare(
      "INSERT INTO oauth_discoveries (id, platform, secret_ref, summary, created_at, expires_at, workspace_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      did,
      id,
      ref,
      JSON.stringify({ accounts: summary, warnings: result.warnings ?? [] }),
      iso(t),
      iso(t.getTime() + DISCOVERY_TTL_MS),
      workspaceId,
    );
    audit(
      "oauth.discovered",
      `connector:${id}`,
      { discovery: did, count: accounts.length },
      workspaceId,
    );
    // The browser lands back in the workspace that started the connection.
    return {
      discoveryId: did,
      redirectTo: `${baseUrl()}/#/setup/${id}?discovery=${did}&workspace=${workspaceId}`,
    };
  }

  /**
   * Finish a Reconnect: the OAuth callback is tied to one existing account. Update that row
   * in place when the provider returned the same external id; otherwise leave it untouched
   * and send the user back to Setup with an error (do not create a second account).
   */
  function finishReconnect(id, st, result) {
    const target = getAccountRow(st.account_id);
    if (target.status === "disconnected")
      throw badRequest(
        `Account ${target.id} was disconnected during sign-in. Connect it again from Setup.`,
      );
    if (connectorIdOf(target) !== id)
      throw badRequest(`Account ${target.id} is not a ${connectorFor(id).name} account.`);
    const accounts = result.accounts ?? [];
    const match = accounts.find((a) => a.externalId === target.external_id);
    if (!match) {
      const got = accounts
        .map((a) => a.handle ?? a.displayName ?? a.externalId)
        .filter(Boolean)
        .join(", ");
      const want = target.handle ?? target.display_name ?? target.external_id;
      throw badRequest(
        `That sign-in was for a different ${connectorFor(id).name} account` +
          (got ? ` (${got})` : "") +
          ` than @${want}. Nothing was changed. Sign in with the account that owns @${want}, or use Connect to add a new account.`,
      );
    }
    const app = apps.row(connectorFor(id).appPlatform);
    const updated = upsertAccount(app?.developerAppId ?? null, match, st.workspace_id, id);
    shareTokens(updated.id, [updated.id]);
    audit(
      "account.reconnect",
      `account:${updated.id}`,
      { connector: id, externalId: match.externalId },
      st.workspace_id,
    );
    return {
      discoveryId: null,
      account: publicAccount(getAccountRow(updated.id)),
      redirectTo: `${baseUrl()}/#/setup/${id}?reconnected=${updated.id}&workspace=${st.workspace_id}`,
    };
  }

  function discoveryRow(did, workspaceId) {
    const row = db.prepare("SELECT * FROM oauth_discoveries WHERE id = ?").get(did);
    if (
      !row ||
      row.expires_at < iso(now()) ||
      (workspaceId != null && row.workspace_id !== workspaceId)
    )
      throw notFound("Discovery not found or expired. Connect again.");
    return row;
  }

  /** The picker: every discovered Page / IG account / X user with where it is connected now. */
  function getDiscovery(did, workspaceId) {
    const row = discoveryRow(did, workspaceId);
    const s = JSON.parse(row.summary);
    const accounts = (s.accounts ?? []).map((a) => {
      const { alreadyConnected, connectedElsewhere } = placementOf(
        a.platform,
        a.externalId,
        row.workspace_id,
      );
      const linking = connectors.get(row.platform)?.linkMode === "secondary";
      const twin = linking ? null : otherConnectorTwin(a, row.platform);
      const otherConnector = twin
        ? {
            connector: connectorIdOf(twin),
            name: connectors.get(connectorIdOf(twin))?.name ?? null,
          }
        : null;
      const linkable = linking ? findLinkableAccount(a) : null;
      return {
        ...a,
        alreadyConnected: linking
          ? Boolean(
              linkable && apiTokenRow(linkable.id, connectors.get(row.platform).secondaryKind),
            )
          : alreadyConnected && !twin,
        connectedElsewhere: linking ? null : connectedElsewhere,
        otherConnector,
        linkToExisting: linkable
          ? { accountId: linkable.id, handle: linkable.handle, displayName: linkable.display_name }
          : null,
        selectable: a.selectable !== false && (linking ? true : !connectedElsewhere && !twin),
      };
    });
    return {
      id: row.id,
      connector: row.platform,
      workspaceId: row.workspace_id,
      expiresAt: row.expires_at,
      ...s,
      accounts,
    };
  }

  /** Connect the selected discovered accounts (by index) into the discovery's workspace. */
  function connectDiscovered(did, indexes, workspaceId) {
    const row = discoveryRow(did, workspaceId);
    if (!Array.isArray(indexes) || indexes.length === 0)
      throw badRequest("Pick at least one account");
    const all = JSON.parse(vault.get(row.secret_ref));
    const app = apps.row(connectorFor(row.platform).appPlatform);
    // developer_apps rows link accounts by id; connector_apps rows (LinkedIn) link by connector.
    const appId = app?.developerAppId ?? null;
    const connected = [];
    const tx = db.transaction(() => {
      for (const i of new Set(indexes)) {
        const acc = all[i];
        if (!acc) throw badRequest(`No discovered account at index ${i}`);
        connected.push(upsertAccount(appId, acc, row.workspace_id, row.platform));
      }
      // One sign-in, one token for every account (LinkedIn): a new consent can invalidate the
      // token the member's other, already connected accounts hold, so they get the new one too.
      if (connected.length)
        shareTokens(
          connected[0].id,
          connected.map((a) => a.id),
        );
      db.prepare("DELETE FROM oauth_discoveries WHERE id = ?").run(did);
    });
    tx();
    vault.delete(row.secret_ref);
    audit(
      "account.connect",
      `connector:${row.platform}`,
      { accounts: connected.map((a) => a.id) },
      row.workspace_id,
    );
    return connected.map((a) => publicAccount(getAccountRow(a.id)));
  }

  /** The connector that owns a row: its `connector` column, or the platform's original one. */
  function connectorIdOf(r) {
    if (r.connector) return r.connector;
    for (const c of connectors.values())
      if (c.claimsLegacyAccounts !== false && c.accountPlatforms.includes(r.platform)) return c.id;
    return null;
  }

  function apiTokenRow(accountId, kind) {
    if (!kind) return null;
    return db
      .prepare("SELECT * FROM account_api_tokens WHERE account_id = ? AND kind = ?")
      .get(Number(accountId), kind);
  }

  function businessTokensOf(r) {
    const row = apiTokenRow(r.id, "tiktok_business");
    if (!row?.token_ref) return null;
    return {
      accessToken: vault.get(row.token_ref),
      refreshToken: row.refresh_token_ref ? vault.get(row.refresh_token_ref) : null,
      expiresAt: row.token_expires_at,
      scope: row.scopes,
      openId: row.open_id,
      status: row.status,
    };
  }

  function saveApiTokens(accountId, kind, tokens) {
    const existing = apiTokenRow(accountId, kind);
    const tokenRef = vault.put(tokens.accessToken, existing?.token_ref ?? undefined);
    let refreshRef = existing?.refresh_token_ref ?? null;
    if (tokens.refreshToken) refreshRef = vault.put(tokens.refreshToken, refreshRef ?? undefined);
    const nowIso = iso(now());
    if (existing) {
      db.prepare(
        `UPDATE account_api_tokens SET token_ref = ?, refresh_token_ref = ?, token_expires_at = ?,
         scopes = ?, open_id = ?, status = 'connected', last_error = NULL, updated_at = ?
         WHERE account_id = ? AND kind = ?`,
      ).run(
        tokenRef,
        refreshRef,
        tokens.expiresAt ?? null,
        tokens.scope ?? existing.scopes,
        tokens.openId ?? existing.open_id,
        nowIso,
        accountId,
        kind,
      );
    } else {
      db.prepare(
        `INSERT INTO account_api_tokens (account_id, kind, token_ref, refresh_token_ref, token_expires_at,
         scopes, open_id, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', ?)`,
      ).run(
        accountId,
        kind,
        tokenRef,
        refreshRef,
        tokens.expiresAt ?? null,
        tokens.scope ?? null,
        tokens.openId ?? null,
        nowIso,
      );
    }
  }

  function clearApiTokens(accountId) {
    const rows = db.prepare("SELECT * FROM account_api_tokens WHERE account_id = ?").all(accountId);
    db.prepare("DELETE FROM account_api_tokens WHERE account_id = ?").run(accountId);
    for (const row of rows) {
      if (row.token_ref) vault.delete(row.token_ref);
      if (row.refresh_token_ref) vault.delete(row.refresh_token_ref);
    }
  }

  /**
   * An existing live TikTok account that a Business API connect should attach to.
   * open_id is application-specific, so we match by @username first, then by external id.
   */
  function findLinkableAccount(acc) {
    if (acc.platform !== "tiktok") return null;
    const live = (r) => r && r.status !== "disconnected";
    if (acc.handle) {
      const byName = db
        .prepare(
          "SELECT * FROM social_accounts WHERE platform = ? AND lower(handle) = lower(?) AND status != 'disconnected'",
        )
        .get(acc.platform, acc.handle.replace(/^@/, ""));
      if (live(byName)) return byName;
    }
    const byId = db
      .prepare("SELECT * FROM social_accounts WHERE platform = ? AND external_id = ?")
      .get(acc.platform, acc.externalId);
    return live(byId) ? byId : null;
  }

  /** Scopes of a usable Accounts API grant ("" when none were recorded), or null when there is none. */
  function businessScopesOf(accountId) {
    const row = apiTokenRow(accountId, "tiktok_business");
    if (!row?.token_ref || row.status === "needs_reauth") return null;
    return row.scopes ?? "";
  }

  function hasBusinessTokens(accountId) {
    const row = apiTokenRow(accountId, "tiktok_business");
    return Boolean(row?.token_ref && row.status !== "needs_reauth");
  }

  /**
   * The same Instagram account through another connector (Facebook Login vs Instagram Login).
   * Matched by IG user id first (same platform + external_id), then by username, because it is
   * UNVERIFIED that both logins report the same id (docs/PLATFORM-NOTES.md).
   */
  function otherConnectorTwin(acc, connectorId) {
    if (!connectorId) return null;
    const live = (r) => r && r.status !== "disconnected" && connectorIdOf(r) !== connectorId;
    const byId = db
      .prepare("SELECT * FROM social_accounts WHERE platform = ? AND external_id = ?")
      .get(acc.platform, acc.externalId);
    if (live(byId)) return byId;
    if (!acc.handle) return null;
    const byName = db
      .prepare(
        "SELECT * FROM social_accounts WHERE platform = ? AND lower(handle) = lower(?) AND status != 'disconnected'",
      )
      .all(acc.platform, acc.handle.replace(/^@/, ""));
    return byName.find(live) ?? null;
  }

  const PLATFORM_NAMES = { instagram: "Instagram", linkedin: "LinkedIn", facebook: "Facebook" };

  function twinMessage(acc, twin) {
    const c = connectors.get(connectorIdOf(twin));
    const who = acc.handle ? `@${acc.handle}` : (acc.displayName ?? acc.externalId);
    const kind = PLATFORM_NAMES[acc.platform] ?? acc.platform;
    return (
      `${who} is already connected through “${c?.name ?? connectorIdOf(twin)}”. ` +
      `Connect each ${kind} account with one connector only: disconnect it there first, then connect it here.`
    );
  }

  function attachSecondary(acc, workspaceId, connector) {
    const kind = connector.secondaryKind;
    if (!acc.tokens?.accessToken)
      throw badRequest(`Discovered account ${acc.handle ?? acc.externalId} has no token`);
    let existing = findLinkableAccount(acc);
    if (!existing) {
      const meta = JSON.stringify(acc.meta ?? {});
      const info = db
        .prepare(
          `INSERT INTO social_accounts (handle, display_name, capabilities, token_ref, refresh_token_ref, scopes,
           token_expires_at, meta, developer_app_id, connector, platform, external_id, workspace_id, status)
           VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, NULL, 'tiktok', ?, ?, ?, 'connected')`,
        )
        .run(
          acc.handle ?? null,
          acc.displayName ?? null,
          JSON.stringify(acc.capabilities ?? ["analytics", "inbox"]),
          meta,
          acc.platform,
          acc.externalId,
          workspaceId,
        );
      existing = getAccountRow(Number(info.lastInsertRowid));
    } else {
      const meta = { ...JSON.parse(existing.meta || "{}"), ...(acc.meta ?? {}) };
      if (acc.tokens.openId) meta.businessOpenId = acc.tokens.openId;
      const handle = existing.handle || acc.handle || null;
      const display = existing.display_name || acc.displayName || null;
      db.prepare(
        "UPDATE social_accounts SET handle = ?, display_name = ?, meta = ?, status = CASE WHEN status = 'disconnected' THEN 'connected' ELSE status END WHERE id = ?",
      ).run(handle, display, JSON.stringify(meta), existing.id);
    }
    saveApiTokens(existing.id, kind, acc.tokens);
    return { id: existing.id };
  }

  function upsertAccount(appId, acc, workspaceId = 1, connectorId = null) {
    const incoming = connectors.get(connectorId);
    if (incoming?.linkMode === "secondary") return attachSecondary(acc, workspaceId, incoming);

    // Login Kit connecting after Accounts API: merge onto the existing @handle row
    // instead of creating a second TikTok account (open_id is app-specific).
    if (connectorId === "tiktok" && acc.platform === "tiktok") {
      const linkable = findLinkableAccount(acc);
      if (linkable && linkable.external_id !== acc.externalId && !linkable.token_ref) {
        db.prepare("UPDATE social_accounts SET external_id = ? WHERE id = ?").run(
          acc.externalId,
          linkable.id,
        );
      }
    }

    const twin = otherConnectorTwin(acc, connectorId);
    if (twin)
      throw conflict(twinMessage(acc, twin), {
        accountId: twin.id,
        connector: connectorIdOf(twin),
        workspaceId: twin.workspace_id,
      });
    const place = placementOf(acc.platform, acc.externalId, workspaceId);
    if (place.connectedElsewhere)
      throw conflict(
        `${acc.displayName ?? acc.handle ?? acc.externalId} is already connected in workspace “${place.connectedElsewhere.workspaceName}”. ` +
          "Open Accounts in that workspace and use “Duplicate to workspace…” (to use it in both) or “Move to workspace…”.",
        { workspaceId: place.connectedElsewhere.workspaceId },
      );
    let existing = place.existing
      ? db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(place.existing.id)
      : null;
    if (existing && !isMember(existing.id, workspaceId)) {
      // Disconnected in another workspace: archive that row (its posts and history stay there)
      // and connect a fresh row here. UNIQUE(platform, external_id) stays intact.
      db.prepare(
        "UPDATE social_accounts SET external_id = external_id || ':archived:' || id WHERE id = ?",
      ).run(existing.id);
      existing = null;
    }
    if (!acc.tokens?.accessToken)
      throw badRequest(`Discovered account ${acc.handle ?? acc.externalId} has no token`);
    const tokenRef = vault.put(acc.tokens.accessToken, existing?.token_ref ?? undefined);
    let refreshRef = existing?.refresh_token_ref ?? null;
    if (acc.tokens.refreshToken)
      refreshRef = vault.put(acc.tokens.refreshToken, refreshRef ?? undefined);
    const caps = new Set([
      ...JSON.parse(existing?.capabilities || "[]"),
      ...(acc.capabilities ?? []),
    ]);
    const meta = { ...JSON.parse(existing?.meta || "{}"), ...(acc.meta ?? {}) };
    const vals = [
      acc.handle ?? existing?.handle ?? null,
      acc.displayName ?? existing?.display_name ?? null,
      JSON.stringify([...caps]),
      tokenRef,
      refreshRef,
      acc.scopes ?? null,
      acc.tokens.expiresAt ?? null,
      JSON.stringify(meta),
      appId ?? existing?.developer_app_id ?? null,
      connectorId,
    ];
    if (existing) {
      db.prepare(
        `UPDATE social_accounts SET handle = ?, display_name = ?, capabilities = ?, token_ref = ?, refresh_token_ref = ?,
         scopes = ?, token_expires_at = ?, meta = ?, developer_app_id = ?, connector = COALESCE(?, connector), status = 'connected', last_error = NULL WHERE id = ?`,
      ).run(...vals, existing.id);
      return { id: existing.id };
    }
    const info = db
      .prepare(
        `INSERT INTO social_accounts (handle, display_name, capabilities, token_ref, refresh_token_ref, scopes,
         token_expires_at, meta, developer_app_id, connector, platform, external_id, workspace_id, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'connected')`,
      )
      .run(...vals, acc.platform, acc.externalId, workspaceId);
    return { id: Number(info.lastInsertRowid) };
  }

  // ---- Accounts --------------------------------------------------------------------------

  function getAccountRow(accountId) {
    const r = db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(accountId);
    if (!r) throw notFound(`Account ${accountId} not found`);
    return r;
  }

  /**
   * Refresh and reconnect state. Connectors whose refresh needs a refresh token (LinkedIn grants
   * one only to approved partners) can't refresh without it; their accounts show "Needs
   * reconnect" `reconnectWarnMs` before the token expires.
   */
  function tokenState(r) {
    const c = connectors.get(connectorIdOf(r));
    const canRefresh =
      Boolean(c?.refresh) &&
      (!c?.refreshPolicy?.requiresRefreshToken || Boolean(r.refresh_token_ref));
    const out = {
      refreshable: canRefresh,
      autoRefresh: canRefresh && Boolean(c?.refreshPolicy),
    };
    if (c?.reconnectWarnMs && r.token_expires_at && !canRefresh && r.status !== "disconnected") {
      const exp = new Date(r.token_expires_at).getTime();
      out.reconnectBy = r.token_expires_at;
      out.tokenExpiresSoon = exp - now().getTime() <= c.reconnectWarnMs;
    }
    return out;
  }

  /**
   * @param {any} r social_accounts row
   * @param {number} [inWorkspace] the workspace it is being listed in; adds sharing details
   */
  function publicAccount(r, inWorkspace) {
    const sharing = {};
    if (inWorkspace != null) {
      const ms = memberships(r.id);
      sharing.linked = r.workspace_id !== Number(inWorkspace);
      sharing.sharedWith = ms.filter((m) => m.workspaceId !== Number(inWorkspace));
    }
    return {
      id: r.id,
      platform: r.platform,
      workspaceId: r.workspace_id,
      homeWorkspaceId: r.workspace_id,
      ...sharing,
      externalId: r.external_id.replace(/:archived:\d+$/, ""),
      handle: r.handle,
      displayName: r.display_name,
      status: r.status,
      connector: connectorIdOf(r),
      ...tokenState(r),
      capabilities: JSON.parse(r.capabilities || "[]"),
      scopes: r.scopes,
      tokenExpiresAt: r.token_expires_at,
      hasRefreshToken: Boolean(r.refresh_token_ref),
      meta: JSON.parse(r.meta || "{}"),
      lastHealthAt: r.last_health_at,
      lastError: r.last_error,
      needsReconnect: r.status === "needs_reauth",
      reconnectReason: r.status === "needs_reauth" ? reconnectReason(r, r.last_error ?? "") : null,
      ...(r.platform === "tiktok"
        ? {
            tiktokBusinessApi: hasBusinessTokens(r.id) || Boolean(config?.tiktok?.businessApi),
            tiktokBusinessStatus: apiTokenRow(r.id, "tiktok_business")?.status ?? null,
            // Posting mode: inbox (default), direct (Login Kit video.publish) or business (Accounts
            // API video.publish); a mode that isn't ready falls back to inbox with a reason.
            tiktokPostMode: tiktokDirect.resolvePostMode({
              meta: JSON.parse(r.meta || "{}"),
              scopes: r.scopes,
              businessScopes: businessScopesOf(r.id),
            }),
            tiktokDirectScope: tiktokDirect.hasPublishScope(r.scopes),
            tiktokBusinessScopes: businessScopesOf(r.id),
          }
        : {}),
      lastSyncAt: r.last_sync_at,
      createdAt: r.created_at,
    };
  }

  /**
   * Accounts in one workspace. `workspaceId: "all"` is for install-wide internals only (the sync
   * scheduler); routes always pass the request's workspace.
   * @param {{ workspaceId: number|"all" }} opts
   */
  function listAccounts({ workspaceId } = {}) {
    if (workspaceId == null) throw new Error("listAccounts needs a workspaceId (or 'all')");
    if (workspaceId === "all")
      return db
        .prepare("SELECT * FROM social_accounts ORDER BY platform, id")
        .all()
        .map((r) => publicAccount(r));
    // Home accounts plus accounts shared into this workspace (one row each; see migration 010).
    return db
      .prepare(
        `SELECT * FROM social_accounts WHERE id IN
           (SELECT account_id FROM account_members WHERE workspace_id = ?) ORDER BY platform, id`,
      )
      .all(workspaceId)
      .map((r) => publicAccount(r, workspaceId));
  }

  function saveSyncState(accountId, patch) {
    const r = getAccountRow(accountId);
    const next = { ...JSON.parse(r.sync_state || "{}"), ...patch };
    db.prepare("UPDATE social_accounts SET sync_state = ?, last_sync_at = ? WHERE id = ?").run(
      JSON.stringify(next),
      iso(now()),
      accountId,
    );
  }

  function connectorForAccount(r) {
    const c = connectors.get(connectorIdOf(r));
    if (!c) throw notFound(`No connector for platform ${r.platform}`);
    return c;
  }

  function tokensOf(r) {
    return {
      accessToken: r.token_ref ? vault.get(r.token_ref) : null,
      refreshToken: r.refresh_token_ref ? vault.get(r.refresh_token_ref) : null,
      expiresAt: r.token_expires_at,
    };
  }

  function saveTokens(accountId, tokens) {
    const r = getAccountRow(accountId);
    vault.put(tokens.accessToken, r.token_ref);
    let refreshRef = r.refresh_token_ref;
    if (tokens.refreshToken) refreshRef = vault.put(tokens.refreshToken, refreshRef ?? undefined);
    db.prepare(
      "UPDATE social_accounts SET token_expires_at = ?, refresh_token_ref = ?, status = 'connected', last_error = NULL WHERE id = ?",
    ).run(tokens.expiresAt ?? null, refreshRef, accountId);
    shareTokens(accountId);
  }

  /**
   * For connectors with `sharedToken` (one LinkedIn sign-in covers the profile and its Pages):
   * copy account `fromId`'s token to the member's other live accounts on the same connector,
   * matched by meta.memberUrn. `skip` lists ids that already hold it.
   */
  function shareTokens(fromId, skip = []) {
    const r = getAccountRow(fromId);
    const c = connectors.get(connectorIdOf(r));
    const member = JSON.parse(r.meta || "{}").memberUrn;
    if (!c?.sharedToken || !member || !r.token_ref) return;
    const access = vault.get(r.token_ref);
    const refreshTok = r.refresh_token_ref ? vault.get(r.refresh_token_ref) : null;
    const siblings = db
      .prepare(
        "SELECT * FROM social_accounts WHERE connector = ? AND id != ? AND status != 'disconnected' AND json_extract(meta, '$.memberUrn') = ?",
      )
      .all(r.connector ?? c.id, fromId, member);
    for (const s of siblings) {
      if (skip.includes(s.id)) continue;
      const tokenRef = vault.put(access, s.token_ref ?? undefined);
      const refreshRef = refreshTok
        ? vault.put(refreshTok, s.refresh_token_ref ?? undefined)
        : s.refresh_token_ref;
      db.prepare(
        "UPDATE social_accounts SET token_ref = ?, refresh_token_ref = ?, token_expires_at = ?, scopes = ?, status = CASE WHEN status = 'needs_reauth' THEN 'connected' ELSE status END, last_error = CASE WHEN status = 'needs_reauth' THEN NULL ELSE last_error END WHERE id = ?",
      ).run(tokenRef, refreshRef, r.token_expires_at, r.scopes, s.id);
    }
  }

  function markError(accountId, err) {
    const status = err?.kind === "auth" ? "needs_reauth" : "error";
    let message = String(err?.message ?? err);
    if (status === "needs_reauth") message = reconnectReason(getAccountRow(accountId), message);
    db.prepare("UPDATE social_accounts SET status = ?, last_error = ? WHERE id = ?").run(
      status,
      message.slice(0, 500),
      accountId,
    );
  }

  /**
   * last_error text for an account that needs a reconnect: the provider's message plus what to do.
   * Google expires refresh tokens after 7 days while the OAuth app's publishing status is
   * "Testing" (invalid_grant "Token has been expired or revoked"), so say so for YouTube.
   */
  function reconnectReason(r, message) {
    const base = message.replace(/\s*Reconnect this account\.?\s*$/, "");
    if (/needs? (a )?reconnect/i.test(base)) return base;
    let hint = "Reconnect this account.";
    if (r.platform === "youtube")
      hint =
        "Reconnect this account. If this keeps happening about every 7 days, the Google OAuth app is probably still in Testing, where Google expires refresh tokens after 7 days: publish it (Google Auth Platform > Audience > Publish app), then reconnect once.";
    return `${base.replace(/\.?$/, ".")} ${hint}`;
  }

  /** An account in this workspace (home or shared in), else 404. */
  function accountInWorkspace(accountId, workspaceId) {
    const r = getAccountRow(accountId);
    if (workspaceId != null && !isMember(r.id, workspaceId))
      throw notFound(`Account ${accountId} not found`);
    return r;
  }

  /**
   * Per-account settings. Today: tiktokPostMode ("inbox" | "direct"), stored in meta so it
   * survives reconnects. Direct without the video.publish scope is saved, but publishing falls
   * back to the inbox and the account shows why (publicAccount().tiktokPostMode).
   */
  function updateAccountSettings(accountId, workspaceId, settings = {}) {
    const r = accountInWorkspace(accountId, workspaceId);
    const meta = JSON.parse(r.meta || "{}");
    if (settings.tiktokPostMode !== undefined) {
      if (r.platform !== "tiktok")
        throw badRequest("tiktokPostMode applies to TikTok accounts only");
      if (!tiktokDirect.TT_POST_MODES.includes(settings.tiktokPostMode))
        throw badRequest(`tiktokPostMode must be one of ${tiktokDirect.TT_POST_MODES.join(", ")}`);
      meta.tiktokPostMode = settings.tiktokPostMode;
    }
    db.prepare("UPDATE social_accounts SET meta = ? WHERE id = ?").run(JSON.stringify(meta), r.id);
    return publicAccount(getAccountRow(r.id), workspaceId);
  }

  /** TikTok Query Creator Info for the Direct Post editor (one call to TikTok; 20/min per token). */
  async function tiktokCreatorInfo(accountId, workspaceId) {
    const r = accountInWorkspace(accountId, workspaceId);
    if (r.platform !== "tiktok") throw badRequest("Creator info is for TikTok accounts only");
    const adapter = getProvider("tiktok");
    const info = await adapter.creatorInfo(accountContext(r.id));
    return { accountId: r.id, ...info };
  }

  /**
   * Ask TikTok which scopes the Accounts API token really has (/tt_user/token_info/get/) and
   * store them, so the Business API posting mode knows whether Video Publish was granted.
   */
  async function tiktokBusinessCheck(accountId, workspaceId) {
    const r = accountInWorkspace(accountId, workspaceId);
    if (r.platform !== "tiktok") throw badRequest("This check is for TikTok accounts only");
    const ac = accountContext(r.id);
    if (!ac.businessTokens?.accessToken || !ac.businessApp)
      throw badRequest(
        "This TikTok account isn't connected to the TikTok Accounts API. Connect it under Setup → TikTok Accounts API.",
      );
    const info = await tiktokBusinessPublish.tokenInfo({
      app: ac.businessApp,
      tokens: ac.businessTokens,
      http,
    });
    db.prepare(
      "UPDATE account_api_tokens SET scopes = ?, updated_at = ? WHERE account_id = ? AND kind = 'tiktok_business'",
    ).run(info.scope, iso(now()), r.id);
    audit("account.tiktok_business_scopes", `account:${r.id}`, { scope: info.scope });
    return {
      scope: info.scope,
      videoPublish: tiktokBusinessPublish.hasVideoPublish(info.scope),
      account: publicAccount(getAccountRow(r.id), workspaceId),
    };
  }

  /**
   * Add or check a URL property (the domain TikTok downloads videos from) with the TikTok for
   * Business app's id and secret. Owner-triggered; nothing is published.
   */
  async function tiktokUrlProperty({ action, url, propertyType }) {
    if (!connectors.has("tiktok_business")) throw badRequest("TikTok Accounts API isn't available");
    const app = apps.getApp("tiktok_business");
    if (!app?.clientId || !app?.clientSecret)
      throw badRequest(
        "Save the TikTok for Business App ID and Secret in Setup → TikTok Accounts API first.",
      );
    return tiktokBusinessPublish.urlProperty({ app, http, action, url, propertyType });
  }

  /** Everything an adapter needs to act for one account. */
  function accountContext(accountId) {
    const r = getAccountRow(accountId);
    if (r.status === "disconnected")
      throw badRequest(`Account ${accountId} is disconnected. Reconnect it in Setup.`);
    const c = connectorForAccount(r);
    const app = apps.getApp(c.id);
    return {
      connector: c,
      app,
      account: {
        ...publicAccount(r),
        syncState: JSON.parse(r.sync_state || "{}"),
        businessScopes: r.platform === "tiktok" ? businessScopesOf(r.id) : null,
      },
      tokens: tokensOf(r),
      http,
      spend: spendFor(r.platform, accountId),
      budget: usage?.callBudgetFor?.(c, app, { ...publicAccount(r) }, accountId),
      quota: r.platform === "youtube" ? quota?.forProvider("youtube") : undefined,
      flags: {
        tiktokBusinessApi:
          hasBusinessTokens(r.id) ||
          Boolean(config?.tiktok?.businessApi || app?.extra?.businessApi),
      },
      businessApp: connectors.has("tiktok_business") ? apps.getApp("tiktok_business") : null,
      businessTokens: r.platform === "tiktok" ? businessTokensOf(r) : null,
      saveTokens: (t) => saveTokens(accountId, t),
      saveBusinessTokens: (t) => saveApiTokens(accountId, "tiktok_business", t),
    };
  }

  async function checkHealth(accountId) {
    const ac = accountContext(accountId);
    const t = iso(now());
    try {
      const res = await ac.connector.health(ac);
      db.prepare(
        "UPDATE social_accounts SET last_health_at = ?, status = ?, last_error = ?, token_expires_at = COALESCE(?, token_expires_at) WHERE id = ?",
      ).run(
        t,
        res.ok ? "connected" : "needs_reauth",
        res.ok ? null : (res.detail ?? "unhealthy"),
        res.expiresAt ?? null,
        accountId,
      );
      return { ...res, account: publicAccount(getAccountRow(accountId)) };
    } catch (err) {
      db.prepare("UPDATE social_accounts SET last_health_at = ? WHERE id = ?").run(t, accountId);
      markError(accountId, err);
      return {
        ok: false,
        detail: String(err.message),
        kind: err.kind,
        account: publicAccount(getAccountRow(accountId)),
      };
    }
  }

  const TRANSIENT = new Set(["network", "server", "rate_limit"]);

  /** When the token was issued: meta.tokenIssuedAt, else created_at for rows without it. */
  function tokenIssuedAt(r) {
    const m = JSON.parse(r.meta || "{}");
    return m.tokenIssuedAt ?? r.created_at ?? null;
  }

  async function refresh(accountId, { source = "user" } = {}) {
    const ac = accountContext(accountId);
    if (!ac.connector.refresh)
      throw badRequest(
        `${ac.connector.name} tokens cannot be refreshed in place; reconnect instead.`,
      );
    const r = getAccountRow(accountId);
    if (ac.connector.refreshPolicy?.requiresRefreshToken && !r.refresh_token_ref)
      throw badRequest(
        `${ac.connector.name} didn't grant a refresh token for this app, so its tokens can't be refreshed. Reconnect before ${r.token_expires_at ?? "the token expires"}.`,
      );
    const minAge = ac.connector.refreshPolicy?.minAgeMs ?? 0;
    const issued = tokenIssuedAt(r);
    if (minAge && issued && now().getTime() - new Date(issued).getTime() < minAge) {
      const at = new Date(new Date(issued).getTime() + minAge);
      throw badRequest(
        `${ac.connector.name} tokens can be refreshed once they are 24 hours old (after ${at.toISOString()}).`,
      );
    }
    try {
      const tokens = await ac.connector.refresh(ac);
      saveTokens(accountId, tokens);
      if (ac.connector.refreshPolicy) {
        const m = JSON.parse(getAccountRow(accountId).meta || "{}");
        db.prepare("UPDATE social_accounts SET meta = ? WHERE id = ?").run(
          JSON.stringify({ ...m, tokenIssuedAt: iso(now()) }),
          accountId,
        );
      }
      audit("account.refresh", `account:${accountId}`, {
        expiresAt: tokens.expiresAt ?? null,
        source,
      });
      return publicAccount(getAccountRow(accountId));
    } catch (err) {
      if (ac.connector.refreshPolicy && !TRANSIENT.has(err.kind)) {
        // A long-lived token that can't be refreshed won't come back: ask for a reconnect.
        db.prepare(
          "UPDATE social_accounts SET status = 'needs_reauth', last_error = ? WHERE id = ?",
        ).run(
          `Token refresh failed: ${String(err.message).slice(0, 400)}. Reconnect this account.`,
          accountId,
        );
      } else markError(accountId, err);
      audit("account.refresh_failed", `account:${accountId}`, {
        kind: err.kind ?? null,
        message: String(err.message).slice(0, 300),
        source,
      });
      throw err;
    }
  }

  /**
   * Accounts whose connector has a refreshPolicy and whose token expires within renewWithinMs
   * (and is old enough to refresh). Expired tokens can't be refreshed: they go to needs_reauth.
   */
  function refreshCandidates() {
    const t = now().getTime();
    const out = [];
    for (const r of db
      .prepare(
        "SELECT * FROM social_accounts WHERE status IN ('connected','error') AND token_ref IS NOT NULL AND token_expires_at IS NOT NULL",
      )
      .all()) {
      const c = connectors.get(connectorIdOf(r));
      const p = c?.refreshPolicy;
      if (!p || !c.refresh) continue;
      const exp = new Date(r.token_expires_at).getTime();
      if (exp <= t) {
        db.prepare(
          "UPDATE social_accounts SET status = 'needs_reauth', last_error = ? WHERE id = ?",
        ).run("The token expired before it could be refreshed. Reconnect this account.", r.id);
        audit("account.token_expired", `account:${r.id}`, { expiresAt: r.token_expires_at });
        continue;
      }
      if (p.requiresRefreshToken && !r.refresh_token_ref) continue; // shown as "Needs reconnect"
      const issued = tokenIssuedAt(r);
      const oldEnough = !issued || t - new Date(issued).getTime() >= (p.minAgeMs ?? 0);
      if (exp - t <= p.renewWithinMs && oldEnough) out.push(r.id);
    }
    return out;
  }

  /** Accounts API access tokens last one day; refresh when expired or within 6 hours. */
  function businessRefreshCandidates() {
    const t = now().getTime();
    const out = [];
    for (const row of db
      .prepare(
        "SELECT * FROM account_api_tokens WHERE kind = 'tiktok_business' AND refresh_token_ref IS NOT NULL AND status != 'needs_reauth'",
      )
      .all()) {
      const exp = row.token_expires_at ? Date.parse(row.token_expires_at) : 0;
      if (!exp || exp - t <= 6 * 3600_000) out.push(row);
    }
    return out;
  }

  async function refreshBusiness(accountId) {
    const ac = accountContext(accountId);
    const c = connectors.get("tiktok_business");
    if (!c?.refresh) throw badRequest("TikTok Accounts API cannot be refreshed in place.");
    try {
      const tokens = await c.refresh(ac);
      saveApiTokens(accountId, "tiktok_business", tokens);
      audit("account.refresh", `account:${accountId}`, {
        kind: "tiktok_business",
        expiresAt: tokens.expiresAt ?? null,
        source: "job",
      });
      return tokens;
    } catch (err) {
      if (!["network", "server", "rate_limit"].includes(err.kind)) {
        db.prepare(
          "UPDATE account_api_tokens SET status = 'needs_reauth', last_error = ?, updated_at = ? WHERE account_id = ? AND kind = 'tiktok_business'",
        ).run(String(err.message).slice(0, 400), iso(now()), accountId);
      }
      audit("account.refresh_failed", `account:${accountId}`, {
        kind: err.kind ?? null,
        message: String(err.message).slice(0, 300),
        source: "job",
        api: "tiktok_business",
      });
      throw err;
    }
  }

  /** The refresh_tokens job: refresh every due token; failures are recorded on the account. */
  async function refreshDue() {
    const results = [];
    for (const id of refreshCandidates()) {
      // A shared token refreshed for a sibling account already renewed this one.
      if (!refreshCandidates().includes(id)) continue;
      try {
        await refresh(id, { source: "job" });
        results.push({ accountId: id, ok: true });
      } catch (err) {
        results.push({ accountId: id, ok: false, kind: err.kind ?? null });
      }
    }
    for (const row of businessRefreshCandidates()) {
      try {
        await refreshBusiness(row.account_id);
        results.push({ accountId: row.account_id, ok: true, api: "tiktok_business" });
      } catch (err) {
        results.push({
          accountId: row.account_id,
          ok: false,
          kind: err.kind ?? null,
          api: "tiktok_business",
        });
      }
    }
    return results;
  }

  /** Disconnect: best-effort revoke at the provider, then delete local tokens and the row. */
  async function disconnect(accountId, { revoke = true } = {}) {
    const ac = accountContext(accountId);
    let revoked = null;
    if (revoke && ac.connector.revoke) {
      try {
        await ac.connector.revoke(ac);
        revoked = true;
      } catch (err) {
        revoked = `failed: ${err.message}`;
      }
    }
    if (revoke && ac.businessTokens?.accessToken) {
      try {
        await connectors.get("tiktok_business")?.revoke?.(ac);
      } catch (err) {
        revoked = `${revoked ?? "ok"}; business revoke failed: ${err.message}`;
      }
    }
    // Soft delete: keep the row so post history, inbox and analytics stay intact; drop all tokens.
    const r = getAccountRow(accountId);
    clearApiTokens(accountId);
    db.prepare(
      "UPDATE social_accounts SET status = 'disconnected', token_ref = NULL, refresh_token_ref = NULL, developer_app_id = NULL, token_expires_at = NULL WHERE id = ?",
    ).run(accountId);
    if (r.token_ref) vault.delete(r.token_ref);
    if (r.refresh_token_ref) vault.delete(r.refresh_token_ref);
    // A fully disconnected account is in no workspace but its home (callers release shares first).
    db.prepare("DELETE FROM account_workspaces WHERE account_id = ?").run(accountId);
    audit("account.disconnect", `account:${accountId}`, { platform: r.platform, revoked });
    return { ok: true, revoked };
  }

  return {
    startOAuth,
    handleCallback,
    finishFromRedirectUrl,
    fromPastedToken,
    getDiscovery,
    connectDiscovered,
    listAccounts,
    publicAccount,
    isMember,
    memberships,
    getAccountRow,
    accountContext,
    updateAccountSettings,
    tiktokCreatorInfo,
    tiktokBusinessCheck,
    tiktokUrlProperty,
    businessScopesOf,
    saveTokens,
    saveSyncState,
    markError,
    checkHealth,
    refresh,
    refreshCandidates,
    refreshDue,
    disconnect,
  };
}
