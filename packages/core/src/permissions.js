/**
 * The one capability map. Roles are set per workspace; the installation owner is above Admin.
 * The server checks these for every route (dashboard, REST and MCP alike); the UI only uses them
 * to hide or disable what a role can't do.
 *
 * Each capability has the phrase used in "Your role (Editor) can't <phrase>" errors.
 */
export const CAPABILITIES = {
  // --- read (Viewer / Analyst) ---
  "workspace.read": "view this workspace",
  "posts.read": "view posts",
  "campaigns.read": "view campaigns",
  "analytics.read": "view analytics",
  "inbox.read": "view the inbox",
  "discover.read": "view trends and influencers",
  "media.read": "view media",
  // --- Editor ---
  "posts.create": "create posts",
  "posts.edit": "edit draft posts",
  "media.upload": "upload media",
  "campaigns.edit": "create or edit campaigns",
  "replies.draft": "draft replies",
  "inbox.triage": "change inbox item status",
  "discover.edit": "add topics, influencers and ideas",
  "ai.use": "use in-app AI",
  // --- Publisher ---
  "posts.approve": "approve posts",
  "posts.schedule": "schedule posts",
  "posts.publish": "publish posts",
  "posts.edit_any": "edit approved, scheduled or published posts",
  "posts.unschedule": "move posts back to Draft",
  "posts.delete": "delete posts",
  "replies.send": "send replies",
  // --- Admin (this workspace) ---
  "campaigns.delete": "delete campaigns",
  "accounts.manage": "connect or manage accounts",
  "workspace.settings": "change workspace settings",
  "discover.manage": "change topic sources, tracking and paid collection",
  "sync.run": "start a sync",
  "users.manage": "manage users and roles",
  // --- Installation owner only ---
  "settings.global": "change global settings",
  "workspaces.manage": "create or delete workspaces",
  "network.manage": "manage network access and paired devices",
  "developer_apps.manage": "change platform developer apps",
  "accounts.transfer": "move or share accounts between workspaces",
  "agent_keys.manage": "view or rotate workspace agent keys",
  "users.global": "disable users or reset their passwords",
};

export const ROLES = ["viewer", "editor", "publisher", "admin"];
export const ROLE_LABELS = {
  viewer: "Viewer",
  editor: "Editor",
  publisher: "Publisher",
  admin: "Admin",
  owner: "Owner",
};

const READ = [
  "workspace.read",
  "posts.read",
  "campaigns.read",
  "analytics.read",
  "inbox.read",
  "discover.read",
  "media.read",
];
const EDITOR = [
  ...READ,
  "posts.create",
  "posts.edit",
  "media.upload",
  "campaigns.edit",
  "replies.draft",
  "inbox.triage",
  "discover.edit",
  "ai.use",
];
const PUBLISHER = [
  ...EDITOR,
  "posts.approve",
  "posts.schedule",
  "posts.publish",
  "posts.edit_any",
  "posts.unschedule",
  "posts.delete",
  "replies.send",
];
const ADMIN = [
  ...PUBLISHER,
  "campaigns.delete",
  "accounts.manage",
  "workspace.settings",
  "discover.manage",
  "sync.run",
  "users.manage",
];

/** role -> capabilities (frozen sets). */
export const ROLE_CAPS = Object.freeze({
  viewer: Object.freeze(new Set(READ)),
  editor: Object.freeze(new Set(EDITOR)),
  publisher: Object.freeze(new Set(PUBLISHER)),
  admin: Object.freeze(new Set(ADMIN)),
  owner: Object.freeze(new Set(Object.keys(CAPABILITIES))),
});

/** Post statuses an Editor may edit (Suggested, Draft/Pending). */
export const EDITOR_EDITABLE_STATUSES = new Set(["suggested", "draft", "pending"]);

/**
 * Personal token scope presets. A token's capabilities are its scopes ∩ its owner's current role,
 * so a preset never grants more than the role.
 */
export const TOKEN_SCOPES = {
  full: { label: "Same as my role", caps: null },
  read: { label: "Read-only", caps: READ },
  analytics: { label: "Analytics only", caps: ["workspace.read", "analytics.read"] },
  drafting: {
    label: "Read + drafting",
    caps: [...READ, "posts.create", "posts.edit", "media.upload", "replies.draft"],
  },
};

export const isRole = (r) => ROLES.includes(r);
/** Roles assigned per workspace (Admin included). Only the installation owner has every workspace. */
export const WORKSPACE_ROLES = ["viewer", "editor", "publisher", "admin"];
export const isWorkspaceRole = (r) => WORKSPACE_ROLES.includes(r);
export const roleRank = (r) => (r === "owner" ? 99 : ROLES.indexOf(r));

/** Capabilities of a role (unknown/none -> empty set). */
export function capsOf(role) {
  return ROLE_CAPS[role] ?? new Set();
}

/**
 * Effective capabilities: the role's, narrowed by token scopes when given.
 * @param {string|null} role
 * @param {string[]|null} [scopes] token scope names (preset names or capability names); null = full
 */
export function effectiveCaps(role, scopes = null) {
  const base = capsOf(role);
  if (!scopes || scopes.includes("full")) return new Set(base);
  const want = new Set();
  for (const s of scopes) {
    if (TOKEN_SCOPES[s]?.caps) for (const c of TOKEN_SCOPES[s].caps) want.add(c);
    else if (CAPABILITIES[s]) want.add(s);
  }
  return new Set([...base].filter((c) => want.has(c)));
}

/** True when the role (narrowed by scopes) has the capability. */
export function can(role, cap, scopes = null) {
  return effectiveCaps(role, scopes).has(cap);
}

/** "Your role (Editor) can't approve posts" / "This token is limited to … and can't …". */
export function deniedMessage(role, cap, { token = false } = {}) {
  const what = CAPABILITIES[cap] ?? cap;
  const r = ROLE_LABELS[role] ?? "None";
  if (token && capsOf(role).has(cap))
    return `This token's scopes don't include "${cap}", so it can't ${what} (your role, ${r}, can; create a token with more scope).`;
  if (!role) return `You don't have a role in this workspace, so you can't ${what}.`;
  return `Your role (${r}) can't ${what}.`;
}
