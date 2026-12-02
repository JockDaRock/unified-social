import { xGuide, X_SCOPES } from "./guide.js";
import * as oauth from "./oauth.js";
import { createXClient } from "./client.js";
import { X_PRICES } from "./pricing.js";

/** X connector: OAuth 2.0 PKCE (public) or PKCE + client secret (confidential). */
export const xConnector = {
  id: "x",
  name: "X",
  appPlatform: "x",
  accountPlatforms: ["x"],
  // https://docs.x.com/fundamentals/developer-apps : "For local development, use http://127.0.0.1 (not localhost)"
  redirect: { defaultHost: "127.0.0.1", hosts: ["127.0.0.1"], path: "/oauth/x/callback" },
  usesPkce: true,
  scopes: X_SCOPES,
  appFields: [
    {
      key: "clientId",
      label: "OAuth 2.0 Client ID",
      required: true,
      help: "Keys and tokens > OAuth 2.0 Client ID",
    },
    {
      key: "clientSecret",
      label: "OAuth 2.0 Client Secret (confidential apps only)",
      secret: true,
      required: false,
      help: "Only Web App / Automated App types have one",
    },
    {
      key: "clientType",
      label: "App type",
      extra: true,
      options: ["public", "confidential"],
      help: "Native App / Single page App = public; Web App / Automated App = confidential",
    },
    {
      key: "ownedReads",
      label: "I own this X developer app (Owned Reads pricing)",
      extra: true,
      options: ["yes", "no"],
      help: "Used only for cost estimates; default no (higher estimate)",
    },
  ],
  guide: xGuide,
  validateApp({ clientId, hasSecret, extra }) {
    const errors = [];
    if (clientId.length < 10) errors.push("That does not look like an OAuth 2.0 Client ID.");
    const type = extra?.clientType ?? (hasSecret ? "confidential" : "public");
    if (type === "confidential" && !hasSecret)
      errors.push("Confidential X apps need the Client Secret.");
    return errors;
  },
  authorizeUrl: oauth.authorizeUrl,

  /** Code -> tokens -> GET /2/users/me (one User: Read). */
  async exchange({ app, redirectUri, code, codeVerifier, http, spend }) {
    const tokens = await oauth.exchangeCode({ app, redirectUri, code, codeVerifier, http });
    const x = createXClient({ app, tokens, http, spend });
    const me = await x.call({
      path: "/users/me",
      operation: "users.me",
      query: { "user.fields": "username,name,profile_image_url" },
      cost: { op: "read.user", usd: X_PRICES.userRead },
    });
    x.record({ op: "read.user", units: 1, unitCost: X_PRICES.userRead });
    const u = me.data?.data ?? {};
    const warnings = [];
    if (!tokens.refreshToken)
      warnings.push(
        "X did not return a refresh token (offline.access not granted); you will need to reconnect every 2 hours.",
      );
    return {
      accounts: [
        {
          platform: "x",
          externalId: u.id,
          handle: u.username,
          displayName: u.name,
          capabilities: ["publish", "mentions", "analytics"],
          scopes: tokens.scope,
          tokens,
          meta: { clientType: oauth.clientTypeOf(app) },
          warnings: [],
        },
      ],
      warnings,
    };
  },

  /**
   * Health without a billed call: the token is valid if unexpired, or if a refresh succeeds
   * (the OAuth token endpoint is not on X's price list).
   */
  async health(ac) {
    const exp = ac.tokens.expiresAt ? new Date(ac.tokens.expiresAt).getTime() : null;
    if (exp && exp - Date.now() > 60_000)
      return {
        ok: true,
        expiresAt: ac.tokens.expiresAt,
        detail: "Access token valid (not yet expired)",
      };
    if (!ac.tokens.refreshToken)
      return { ok: false, detail: "Access token expired and no refresh token. Reconnect." };
    const t = await oauth.refreshTokens(ac);
    ac.saveTokens(t);
    return { ok: true, expiresAt: t.expiresAt, detail: "Token refreshed" };
  },
  refresh: (ac) => oauth.refreshTokens(ac),
  revoke: (ac) => oauth.revokeToken(ac),
};
