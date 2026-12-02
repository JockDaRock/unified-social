import { metaGuide, META_SCOPES } from "./guide.js";
import * as oauth from "./oauth.js";

/** Meta connector (Facebook Pages + linked Instagram professional accounts). */
export const metaConnector = {
  id: "meta",
  name: "Facebook + Instagram",
  appPlatform: "facebook", // developer_apps.platform for the shared Meta app
  accountPlatforms: ["facebook", "instagram"],
  // Unverified: Meta's dashboard says localhost redirects are allowed automatically in Development
  // mode. 127.0.0.1 is offered as an alternative; the pasted-token fallback always works.
  redirect: {
    defaultHost: "localhost",
    hosts: ["localhost", "127.0.0.1"],
    path: "/oauth/meta/callback",
  },
  usesPkce: false,
  scopes: META_SCOPES,
  appFields: [
    { key: "clientId", label: "App ID", required: true, help: "App settings > Basic > App ID" },
    {
      key: "clientSecret",
      label: "App Secret",
      secret: true,
      required: true,
      help: "App settings > Basic > App Secret",
    },
    {
      key: "configId",
      label: "Configuration ID (optional)",
      extra: true,
      help: "Facebook Login for Business > Configurations",
    },
    {
      key: "redirectHost",
      label: "Redirect host",
      extra: true,
      options: ["localhost", "127.0.0.1"],
      help: "Use what Meta accepts for your app",
    },
  ],
  guide: metaGuide,
  validateApp({ clientId, hasSecret }) {
    const errors = [];
    if (!/^\d{5,25}$/.test(clientId)) errors.push("Meta App ID should be digits only.");
    if (!hasSecret)
      errors.push("The Meta App Secret is required (it is used server-side for token exchange).");
    return errors;
  },
  authorizeUrl: (args) => oauth.authorizeUrl({ ...args, scopes: META_SCOPES }),
  exchange: oauth.exchange,
  fromPastedToken: oauth.fromPastedToken,
  health(ac) {
    return oauth.health({ ...ac, connector: metaConnector });
  },
  // Page tokens obtained from a long-lived user token do not expire, so there is no refresh step;
  // if Meta invalidates them (password change, removed role), the user reconnects.
  refresh: null,
  // No per-account revoke: DELETE /me/permissions would revoke the whole app for every Page.
  revoke: null,
};
