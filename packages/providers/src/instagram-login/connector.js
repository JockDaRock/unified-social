import { igLoginGuide, IG_LOGIN_SCOPES } from "./guide.js";
import * as oauth from "./oauth.js";

/**
 * Instagram API with Instagram Login. Same account platform ("instagram") and adapter as the
 * Facebook Login connector; the adapter switches to graph.instagram.com for these accounts.
 */
export const instagramLoginConnector = {
  id: "instagram_login",
  name: "Instagram (Instagram Login)",
  appPlatform: "instagram", // developer_apps.platform: its own app, separate from the Meta one
  accountPlatforms: ["instagram"],
  // Only accounts stored with connector = 'instagram_login' use this connector; older rows with no
  // connector belong to the Facebook Login connector.
  claimsLegacyAccounts: false,
  // Meta wants an https redirect URL (community reports; not in Meta's docs, see
  // docs/PLATFORM-NOTES.md). The app serves it from a local https listener on port + 1.
  redirect: {
    scheme: "https",
    portOffset: 1,
    defaultHost: "localhost",
    hosts: ["localhost"],
    path: "/oauth/instagram_login/callback",
  },
  usesPkce: false,
  supportsPastedRedirect: true,
  scopes: IG_LOGIN_SCOPES,
  appFields: [
    {
      key: "clientId",
      label: "Instagram app ID",
      required: true,
      help: "Instagram use case > API setup with Instagram login > Instagram app ID",
    },
    {
      key: "clientSecret",
      label: "Instagram app secret",
      secret: true,
      required: true,
      help: "Same page > Instagram app secret (click Show)",
    },
  ],
  guide: igLoginGuide,
  validateApp({ clientId, hasSecret }) {
    const errors = [];
    if (!/^\d{5,25}$/.test(clientId)) errors.push("The Instagram app ID should be digits only.");
    if (!hasSecret)
      errors.push(
        "The Instagram app secret is required (it is used server-side for token exchange).",
      );
    return errors;
  },
  authorizeUrl: (args) => oauth.authorizeUrl({ ...args, scopes: IG_LOGIN_SCOPES }),
  exchange: oauth.exchange,
  fromPastedToken: null,
  health: (ac) => oauth.health(ac),
  // Long-lived tokens last 60 days and are refreshed by the refresh_tokens job (server).
  refresh: (ac, now) => oauth.refresh(ac, now),
  // Refresh once the token is past half its life (30 of ~60 days left), so a closed laptop or a
  // failed attempt still leaves weeks of hourly retries before it expires.
  refreshPolicy: { minAgeMs: oauth.MIN_TOKEN_AGE_MS, renewWithinMs: 30 * 24 * 3600_000 },
  revoke: null,
};
