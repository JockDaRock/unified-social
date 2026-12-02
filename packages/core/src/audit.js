import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request "who" for audit events: the server enters { userId, tokenId } for each request, so
 * every audit row records the signed-in user and personal token without threading them through
 * every service call.
 */
export const auditContext = new AsyncLocalStorage();

/**
 * Append an immutable audit event.
 * @param {import("better-sqlite3").Database} db
 * @param {{ actor: string, action: string, resource?: string, detail?: object, workspaceId?: number|null, userId?: number|null, tokenId?: number|null }} evt
 *   workspaceId: the workspace the event belongs to; null/omitted = install-wide.
 */
export function audit(
  db,
  { actor, action, resource = null, detail = null, workspaceId = null, userId, tokenId },
) {
  const who = auditContext.getStore() ?? {};
  db.prepare(
    "INSERT INTO audit_events (actor, action, resource, detail, workspace_id, user_id, token_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    actor,
    action,
    resource,
    detail ? JSON.stringify(detail) : null,
    workspaceId ?? null,
    userId ?? who.userId ?? null,
    tokenId ?? who.tokenId ?? null,
  );
}
