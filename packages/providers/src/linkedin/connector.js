import { ProviderError } from "../lib/http.js";
import { CMA_HINT, createLinkedInClient, LI_DEFAULT_VERSION, splitScopes } from "./client.js";
import {
  linkedinCmaGuide,
  linkedinPersonalGuide,
  LI_CMA_SCOPE_OPTIONS,
  LI_PERSONAL_SCOPES,
} from "./guide.js";
import * as oauth from "./oauth.js";

/**
 * Two LinkedIn connectors, both producing accounts of platform "linkedin" (told apart by
 * social_accounts.connector):
 *  - "linkedin": the self-serve personal app (Share on LinkedIn + Sign In with LinkedIn using
 *    OpenID Connect). One account: the member's profile. Publishing only.
 *  - "linkedin_cma": a separate app with the Community Management API (LinkedIn grants it on a
 *    new app with no other products, so it can't be the same app). One sign-in yields the
 *    member's profile plus every Page they administer. Features follow the granted scopes; the
 *    rest show "needs Community Management API approval".
 * Sources (checked 2026-10-23) are listed in client.js, oauth.js, guide.js and
 * docs/PLATFORM-NOTES.md.
 */
const PROVIDER = "linkedin";
const DAY = 86400_000;
/** Show "Needs reconnect" this long before a token that can't be refreshed expires. */
export const RECONNECT_WARN_MS = 7 * DAY;

export const personUrn = (id) => `urn:li:person:${id}`;
export const orgUrn = (id) => `urn:li:organization:${id}`;
const has = (granted, s) => granted.includes(s);

const NO_MEMBER_SOCIAL =
  "LinkedIn doesn't let apps read a member's own posts or comments (r_member_social is closed), so this profile has no Inbox.";

/** What a person account can do with these scopes, plus what is missing and why. */
export function personFeatures(granted, via) {
  const capabilities = [];
  const limitations = [NO_MEMBER_SOCIAL];
  if (has(granted, "w_member_social")) capabilities.push("publish");
  else limitations.push("Publishing needs w_member_social (Share on LinkedIn).");
  if (has(granted, "r_member_postAnalytics") || has(granted, "r_member_profileAnalytics"))
    capabilities.push("analytics");
  else
    limitations.push(
      via === "cma"
        ? "Profile analytics need r_member_postAnalytics / r_member_profileAnalytics: tick them in Setup once your Community Management API access shows them."
        : "Profile analytics need Community Management API approval: connect your profile through the LinkedIn Pages app once it is approved.",
    );
  return { capabilities, limitations };
}

/** What a Page (organization) account can do with these scopes. */
export function orgFeatures(granted) {
  const capabilities = [];
  const limitations = [];
  const need = (feature, scopes) =>
    limitations.push(`${feature} needs Community Management API approval (${scopes}).`);
  if (has(granted, "w_organization_social")) capabilities.push("publish");
  else need("Publishing as the Page", "w_organization_social");
  if (has(granted, "r_organization_social") || has(granted, "r_organization_social_feed"))
    capabilities.push("comments");
  else need("Reading Page posts and comments", "r_organization_social, r_organization_social_feed");
  if (has(granted, "w_organization_social_feed") || has(granted, "w_organization_social"))
    capabilities.push("reply");
  else need("Replying as the Page", "w_organization_social_feed");
  if (has(granted, "rw_organization_admin")) capabilities.push("mentions", "analytics");
  else need("Mentions and Page analytics", "rw_organization_admin");
  return { capabilities, limitations };
}

function tokenPart(t) {
  return {
    accessToken: t.accessToken,
    refreshToken: t.refreshToken ?? null,
    expiresAt: t.expiresAt,
  };
}

function metaBase(t, granted, via) {
  return {
    via,
    grantedScopes: granted,
    tokenIssuedAt: t.issuedAt ?? null,
    refreshTokenExpiresAt: t.refreshTokenExpiresAt ?? null,
  };
}

async function v2Get(http, token, path, operation) {
  const { data } = await createLinkedInClient({ tokens: { accessToken: token }, http }).call({
    v2: true,
    path,
    operation,
  });
  return data ?? {};
}

/** OIDC userinfo: sub is the member id used in urn:li:person:{sub}. */
export const userinfo = (http, token) => v2Get(http, token, "/userinfo", "oidc.userinfo");
/** Profile API (r_basicprofile): id, localizedFirstName, localizedLastName, vanityName. */
export const me = (http, token) => v2Get(http, token, "/me", "profile.me");

/** Pages where the member is an approved ADMINISTRATOR (organizationAcls, rw_organization_admin). */
export async function adminOrgs(li) {
  const { data } = await li.call({
    path: "/organizationAcls",
    query: { q: "roleAssignee", role: "ADMINISTRATOR", state: "APPROVED", count: 100, start: 0 },
    operation: "organizationAcls.roleAssignee",
  });
  const ids = new Set();
  for (const e of data?.elements ?? []) {
    const m = /^urn:li:organization:(\d+)$/.exec(String(e.organization ?? ""));
    if (m && e.state !== "REVOKED") ids.add(m[1]);
  }
  return [...ids];
}

/** One Page's name and vanity name (single GET: BATCH_GET isn't allowed on the Development tier). */
export async function orgInfo(li, id) {
  const { data } = await li.call({ path: `/organizations/${id}`, operation: "organizations.get" });
  return data ?? {};
}

// ---- personal connector ----------------------------------------------------------------

async function exchangePersonal({ app, redirectUri, code, http }) {
  const t = await oauth.exchangeCode({ app, redirectUri, code, http });
  const granted = t.scope.length ? t.scope : LI_PERSONAL_SCOPES;
  const u = await userinfo(http, t.accessToken);
  if (!u.sub)
    throw new ProviderError("LinkedIn did not return your member id (OpenID Connect).", {
      provider: PROVIDER,
      kind: "invalid",
    });
  const { capabilities, limitations } = personFeatures(granted, "personal");
  const warnings = [];
  if (!has(granted, "w_member_social"))
    warnings.push(
      "Share on LinkedIn (w_member_social) was not granted: add the product on the app's Products tab and connect again.",
    );
  return {
    accounts: [
      {
        platform: "linkedin",
        externalId: personUrn(u.sub),
        handle: null,
        displayName: u.name || [u.given_name, u.family_name].filter(Boolean).join(" ") || null,
        selectable: has(granted, "w_member_social"),
        capabilities,
        scopes: granted.join(" "),
        tokens: tokenPart(t),
        meta: {
          ...metaBase(t, granted, "personal"),
          kind: "person",
          urn: personUrn(u.sub),
          memberUrn: personUrn(u.sub),
          picture: u.picture ?? null,
          limitations,
        },
        warnings,
      },
    ],
    warnings: [],
  };
}

// ---- Community Management connector ------------------------------------------------------

export function cmaScopes(app) {
  const picked = splitScopes(app?.extra?.scopes).filter((s) => LI_CMA_SCOPE_OPTIONS.includes(s));
  return picked.length ? picked : LI_CMA_SCOPE_OPTIONS;
}

/** Profile + administered Pages for a Community Management token. */
export async function discoverCma({ app, http, tokens }) {
  const t = tokens;
  const granted = t.scope?.length ? t.scope : cmaScopes(app);
  const li = createLinkedInClient({ app, http, tokens: t });
  const warnings = [];
  const accounts = [];
  let member = null;
  if (has(granted, "r_basicprofile")) {
    const p = await me(http, t.accessToken);
    if (p.id)
      member = {
        id: p.id,
        name: [p.localizedFirstName, p.localizedLastName].filter(Boolean).join(" ") || null,
        vanityName: p.vanityName ?? null,
      };
  }
  if (!member)
    warnings.push(
      "Your profile can't be added: it needs r_basicprofile, which comes with the Community Management API. Tick it in Setup if your app's Auth tab lists it.",
    );
  const memberUrn = member ? personUrn(member.id) : null;
  if (member) {
    const f = personFeatures(granted, "cma");
    accounts.push({
      platform: "linkedin",
      externalId: memberUrn,
      handle: member.vanityName,
      displayName: member.name,
      selectable: f.capabilities.length > 0,
      capabilities: f.capabilities,
      scopes: granted.join(" "),
      tokens: tokenPart(t),
      meta: {
        ...metaBase(t, granted, "cma"),
        kind: "person",
        urn: memberUrn,
        memberUrn,
        limitations: f.limitations,
      },
      warnings: f.capabilities.length
        ? []
        : ["Nothing to do with this profile yet: no posting or analytics scope was granted."],
    });
  }
  if (!has(granted, "rw_organization_admin")) {
    warnings.push(
      `Your Pages can't be listed: LinkedIn shows the Pages you administer only with rw_organization_admin. ${CMA_HINT}`,
    );
    return { accounts, warnings };
  }
  let ids;
  try {
    ids = await adminOrgs(li);
  } catch (err) {
    if (err.kind !== "permission") throw err;
    warnings.push(`LinkedIn refused to list your Pages (${err.message}).`);
    return { accounts, warnings };
  }
  if (!ids.length)
    warnings.push(
      "No Pages found where you are an approved administrator. Page roles are managed on LinkedIn (Page > Admin tools > Manage admins).",
    );
  const f = orgFeatures(granted);
  for (const id of ids.slice(0, 25)) {
    let o = {};
    try {
      o = await orgInfo(li, id);
    } catch (err) {
      if (err.kind === "auth") throw err;
    }
    accounts.push({
      platform: "linkedin",
      externalId: orgUrn(id),
      handle: o.vanityName ?? null,
      displayName: o.localizedName ?? `LinkedIn Page ${id}`,
      selectable: f.capabilities.length > 0,
      capabilities: f.capabilities,
      scopes: granted.join(" "),
      tokens: tokenPart(t),
      meta: {
        ...metaBase(t, granted, "cma"),
        kind: "organization",
        urn: orgUrn(id),
        organizationId: id,
        memberUrn,
        role: "ADMINISTRATOR",
        limitations: f.limitations,
      },
      warnings: f.limitations,
    });
  }
  if (ids.length > 25) warnings.push(`Showing the first 25 of ${ids.length} Pages.`);
  return { accounts, warnings };
}

async function exchangeCma({ app, redirectUri, code, http }) {
  const t = await oauth.exchangeCode({ app, redirectUri, code, http });
  return discoverCma({ app, http, tokens: t });
}

// ---- shared ------------------------------------------------------------------------------

function expiryCheck(ac) {
  if (!ac.tokens?.accessToken)
    throw new ProviderError("No token stored. Reconnect.", { provider: PROVIDER, kind: "auth" });
  const exp = ac.tokens.expiresAt ? new Date(ac.tokens.expiresAt).getTime() : null;
  if (exp && exp <= Date.now())
    return { ok: false, detail: "The LinkedIn token expired (they last 60 days). Reconnect." };
  return null;
}

async function healthPersonal(ac) {
  const expired = expiryCheck(ac);
  if (expired) return expired;
  const u = await userinfo(ac.http, ac.tokens.accessToken);
  if (u.sub && ac.account?.externalId && personUrn(u.sub) !== ac.account.externalId)
    return { ok: false, detail: `This token belongs to ${u.name ?? u.sub}. Reconnect.` };
  return { ok: true, detail: `Token valid for ${u.name ?? "your profile"}` };
}

async function healthCma(ac) {
  const expired = expiryCheck(ac);
  if (expired) return expired;
  const kind = ac.account?.meta?.kind;
  if (kind === "organization") {
    const li = createLinkedInClient(ac);
    let ids;
    try {
      ids = await adminOrgs(li);
    } catch (err) {
      if (err.kind === "permission")
        return { ok: true, detail: `Token valid; Page roles can't be checked. ${CMA_HINT}` };
      throw err;
    }
    const id = String(ac.account.externalId).split(":").pop();
    if (!ids.includes(id))
      return {
        ok: false,
        detail: "You are no longer an administrator of this Page on LinkedIn. Reconnect.",
      };
    return {
      ok: true,
      detail: `Token valid; you administer ${ac.account.displayName ?? "this Page"}`,
    };
  }
  const p = await me(ac.http, ac.tokens.accessToken);
  if (p.id && ac.account?.externalId && personUrn(p.id) !== ac.account.externalId)
    return { ok: false, detail: "This token belongs to another LinkedIn member. Reconnect." };
  return { ok: true, detail: "Token valid for your profile" };
}

const commonFields = (secretHelp) => [
  {
    key: "clientId",
    label: "Client ID",
    required: true,
    help: "Developer Portal > your app > Auth tab > Client ID",
  },
  {
    key: "clientSecret",
    label: "Primary Client Secret",
    secret: true,
    required: true,
    help: secretHelp,
  },
];
const versionField = {
  key: "apiVersion",
  label: "API version (optional)",
  extra: true,
  help: `LinkedIn API version (YYYYMM) sent as Linkedin-Version. Blank = ${LI_DEFAULT_VERSION}. Versions are supported for at least a year: https://learn.microsoft.com/en-us/linkedin/marketing/versioning`,
};
const hostField = {
  key: "redirectHost",
  label: "Redirect host",
  extra: true,
  options: ["localhost", "127.0.0.1"],
  help: "Use what LinkedIn accepts for your app's Authorized redirect URLs",
};

function validateLinkedInApp({ clientId, hasSecret, extra }) {
  const errors = [];
  if (!/^[A-Za-z0-9]{8,40}$/.test(clientId))
    errors.push("The LinkedIn Client ID should be letters and digits (Auth tab > Client ID).");
  if (!hasSecret)
    errors.push(
      "The Primary Client Secret is required (used on this computer for token exchange).",
    );
  if (extra?.apiVersion && !/^\d{6}(\.\d{2})?$/.test(extra.apiVersion))
    errors.push("API version must look like 202610 (YYYYMM).");
  return errors;
}

const tokenPolicy = {
  // Access tokens last 60 days. Only approved MDP partners get refresh tokens: refresh when one
  // exists, otherwise show "Needs reconnect" a week before expiry.
  refresh: (ac, now) => oauth.refresh(ac, now),
  refreshPolicy: { minAgeMs: 0, renewWithinMs: RECONNECT_WARN_MS, requiresRefreshToken: true },
  reconnectWarnMs: RECONNECT_WARN_MS,
  // No revoke: the Authorization Code Flow docs describe no revocation call. Disconnecting
  // deletes the local token; members can also remove the app in their LinkedIn privacy settings.
  revoke: null,
  // LinkedIn counts calls per member and per app per UTC day (Development tier: 100 / 500);
  // the server keeps a local budget (config.linkedin) so syncs stop before LinkedIn's 429.
  dailyCallBudget: { provider: "linkedin" },
};

export const linkedinConnector = {
  id: "linkedin",
  name: "LinkedIn (personal profile)",
  appPlatform: "linkedin", // developer_apps.platform
  accountPlatforms: ["linkedin"],
  claimsLegacyAccounts: false,
  redirect: {
    defaultHost: "localhost",
    hosts: ["localhost", "127.0.0.1"],
    path: "/oauth/linkedin/callback",
  },
  usesPkce: false,
  supportsPastedRedirect: true,
  scopes: LI_PERSONAL_SCOPES,
  appFields: [...commonFields("Auth tab > Primary Client Secret"), versionField, hostField],
  guide: linkedinPersonalGuide,
  validateApp: validateLinkedInApp,
  authorizeUrl: (args) => oauth.authorizeUrl({ ...args, scopes: LI_PERSONAL_SCOPES }),
  exchange: exchangePersonal,
  fromPastedToken: null,
  health: healthPersonal,
  ...tokenPolicy,
};

export const linkedinCmaConnector = {
  id: "linkedin_cma",
  name: "LinkedIn Pages (Community Management)",
  appPlatform: "linkedin_cma", // stored in connector_apps (migration 009)
  accountPlatforms: ["linkedin"],
  claimsLegacyAccounts: false,
  // All accounts from one sign-in share the token; re-consenting with other scopes invalidates
  // the old one, so a reconnect also updates the already-connected siblings.
  sharedToken: true,
  redirect: {
    defaultHost: "localhost",
    hosts: ["localhost", "127.0.0.1"],
    path: "/oauth/linkedin_cma/callback",
  },
  usesPkce: false,
  supportsPastedRedirect: true,
  scopes: LI_CMA_SCOPE_OPTIONS,
  scopesFor: cmaScopes,
  appFields: [
    ...commonFields("Auth tab > Primary Client Secret (of the Community Management app)"),
    {
      key: "scopes",
      label: "Permissions your app has",
      extra: true,
      multi: true,
      options: LI_CMA_SCOPE_OPTIONS,
      help: "Tick exactly what your app's Auth tab lists under OAuth 2.0 scopes. Nothing ticked = all of them.",
    },
    versionField,
    hostField,
  ],
  guide: linkedinCmaGuide,
  validateApp: validateLinkedInApp,
  authorizeUrl: (args) => oauth.authorizeUrl({ ...args, scopes: cmaScopes(args.app) }),
  exchange: exchangeCma,
  fromPastedToken: null,
  health: healthCma,
  ...tokenPolicy,
};
