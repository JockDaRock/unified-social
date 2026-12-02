import { badRequest } from "./http-errors.js";

/** App platforms allowed by developer_apps' CHECK constraint (migration 001). */
const LEGACY_APP_PLATFORMS = new Set([
  "x",
  "facebook",
  "instagram",
  "linkedin",
  "tiktok",
  "reddit",
  "brightdata",
]);
const tableOf = (appPlatform) =>
  LEGACY_APP_PLATFORMS.has(appPlatform) ? "developer_apps" : "connector_apps";

/**
 * BYO developer apps. The app secret lives ONLY in the encrypted vault (secrets table);
 * developer_apps.secret_ref points at it. Public views report hasSecret, never the secret.
 * App platforms outside developer_apps' CHECK list (e.g. "linkedin_cma") are stored in
 * connector_apps (migration 009), which has the same columns.
 */
export function createAppsService({ db, vault, connectors, redirectUriFor }) {
  const now = () => new Date().toISOString();

  /**
   * The stored app row, with `table` and `developerAppId` (the developer_apps id that
   * social_accounts.developer_app_id may reference; null for connector_apps rows).
   */
  function row(appPlatform) {
    const table = tableOf(appPlatform);
    const r = db.prepare(`SELECT * FROM ${table} WHERE platform = ?`).get(appPlatform);
    if (!r) return null;
    return { ...r, table, developerAppId: table === "developer_apps" ? r.id : null };
  }

  /** Full app incl. decrypted secret, for adapters only. */
  function getApp(connectorId) {
    const c = connectors.get(connectorId);
    const r = row(c.appPlatform);
    if (!r) return null;
    return {
      id: r.id,
      platform: r.platform,
      clientId: r.client_id,
      clientSecret: r.secret_ref ? vault.get(r.secret_ref) : null,
      redirectUri: r.redirect_uri,
      extra: JSON.parse(r.extra || "{}"),
    };
  }

  function publicView(connectorId) {
    const c = connectors.get(connectorId);
    const r = row(c.appPlatform);
    return {
      connector: connectorId,
      configured: Boolean(r?.client_id),
      clientId: r?.client_id ?? null,
      hasSecret: Boolean(r?.secret_ref),
      extra: r ? JSON.parse(r.extra || "{}") : {},
      redirectUri: redirectUriFor(connectorId, r ? JSON.parse(r.extra || "{}") : {}),
      updatedAt: r?.updated_at ?? r?.created_at ?? null,
    };
  }

  /**
   * @param {string} connectorId
   * @param {{ clientId: string, clientSecret?: string|null, extra?: object }} input
   *   clientSecret: undefined keeps the stored secret, null/"" removes it.
   */
  function putApp(connectorId, input) {
    const c = connectors.get(connectorId);
    const clientId = String(input.clientId ?? "").trim();
    if (!clientId) throw badRequest("clientId is required");
    const extra = { ...(row(c.appPlatform) ? JSON.parse(row(c.appPlatform).extra || "{}") : {}) };
    for (const f of c.appFields.filter((f) => f.extra)) {
      if (input.extra && f.key in input.extra) {
        const v = input.extra[f.key];
        if (v === null || v === "" || (Array.isArray(v) && v.length === 0)) delete extra[f.key];
        else if (f.multi) {
          // Several options, stored space-separated (e.g. the OAuth scopes the app has).
          const list = (Array.isArray(v) ? v : String(v).split(/[\s,]+/))
            .map((x) => String(x).trim())
            .filter(Boolean);
          const bad = list.filter((x) => f.options && !f.options.includes(x));
          if (bad.length)
            throw badRequest(`${f.key}: unknown value(s) ${bad.join(", ")}`, { fields: bad });
          extra[f.key] = [...new Set(list)].join(" ");
        } else if (f.options && !f.options.includes(v)) {
          throw badRequest(`${f.key} must be one of ${f.options.join(", ")}`);
        } else extra[f.key] = String(v).trim();
      }
    }
    const existing = row(c.appPlatform);
    const table = tableOf(c.appPlatform);
    let secretRef = existing?.secret_ref ?? null;
    let dropSecret = null;
    if (input.clientSecret === null || input.clientSecret === "") {
      dropSecret = secretRef; // deleted after the row stops referencing it (FK)
      secretRef = null;
    } else if (typeof input.clientSecret === "string") {
      secretRef = vault.put(input.clientSecret.trim(), secretRef ?? undefined);
    }
    const errors = c.validateApp?.({ clientId, hasSecret: Boolean(secretRef), extra }) ?? [];
    if (errors.length) throw badRequest(errors.join(" "), { fields: errors });
    const redirectUri = redirectUriFor(connectorId, extra);
    if (existing) {
      db.prepare(
        `UPDATE ${table} SET client_id = ?, secret_ref = ?, redirect_uri = ?, extra = ?, updated_at = ? WHERE id = ?`,
      ).run(clientId, secretRef, redirectUri, JSON.stringify(extra), now(), existing.id);
    } else {
      db.prepare(
        `INSERT INTO ${table} (platform, client_id, secret_ref, redirect_uri, extra, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(c.appPlatform, clientId, secretRef, redirectUri, JSON.stringify(extra), now());
    }
    if (dropSecret) vault.delete(dropSecret);
    return publicView(connectorId);
  }

  /** Remove the app and its secret. Refused while accounts still use it. */
  function deleteApp(connectorId) {
    const c = connectors.get(connectorId);
    const r = row(c.appPlatform);
    if (!r) return false;
    // connector_apps rows aren't referenced by developer_app_id: count by connector instead.
    const inUse =
      r.table === "developer_apps"
        ? db
            .prepare(
              "SELECT COUNT(*) AS n FROM social_accounts WHERE developer_app_id = ? AND status != 'disconnected'",
            )
            .get(r.id).n
        : db
            .prepare(
              "SELECT COUNT(*) AS n FROM social_accounts WHERE connector = ? AND status != 'disconnected'",
            )
            .get(connectorId).n;
    if (inUse) throw badRequest(`Disconnect the ${inUse} account(s) using this app first.`);
    db.prepare(`DELETE FROM ${r.table} WHERE id = ?`).run(r.id);
    if (r.secret_ref) vault.delete(r.secret_ref);
    return true;
  }

  return { getApp, publicView, putApp, deleteApp, row };
}
