/**
 * Test helpers for users & roles: create a user through a real invite (roles per workspace) and
 * give them a personal token.
 */
export async function makeUser(
  svc,
  username,
  roles,
  { password = "correct horse battery", scopes, workspaceId, workspaceIds } = {},
) {
  // roles: { workspaceId: "viewer" | "editor" | "publisher" | "admin" }.
  const ownerId = svc.users.ownerId();
  const map = typeof roles === "string" ? { 1: roles } : roles;
  const list = Object.entries(map).map(([w, role]) => ({ workspaceId: Number(w), role }));
  const inv = svc.users.createInvite(ownerId, { roles: list });
  const user = await svc.users.acceptInvite(inv.code, { username, password });
  const tok = svc.users.createToken(user.id, {
    name: `${username} test`,
    scopes,
    workspaceId,
    workspaceIds,
  });
  return { user, token: tok.token, tokenId: tok.id, password };
}

export const bearer = (t) => ({ authorization: `Bearer ${t}` });
