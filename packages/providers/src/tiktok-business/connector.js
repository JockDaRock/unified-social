import { TTB_SCOPES, tiktokBusinessGuide } from "./guide.js";
import * as oauth from "./oauth.js";
import { createBusinessClient } from "./client.js";

const PROFILE_FIELDS = [
  "username",
  "display_name",
  "profile_image",
  "is_business_account",
  "has_advanced_access",
];

export const tiktokBusinessConnector = {
  id: "tiktok_business",
  name: "TikTok Accounts API",
  appPlatform: "tiktok_business",
  accountPlatforms: ["tiktok"],
  // Login Kit remains the account's primary connector; we attach tokens to that row.
  claimsLegacyAccounts: false,
  linkMode: "secondary",
  secondaryKind: "tiktok_business",
  redirect: {
    defaultHost: "127.0.0.1",
    hosts: ["127.0.0.1"],
    path: "/oauth/tiktok_business/callback/",
    publicOk: true,
    publicOnly: true,
  },
  usesPkce: false,
  supportsPastedRedirect: true,
  authCodeParam: "auth_code",
  scopes: TTB_SCOPES,
  appFields: [
    {
      key: "clientId",
      label: "App ID",
      required: true,
      help: "TikTok for Business Developers → My Apps → App Detail → Basic Information → App ID",
    },
    {
      key: "clientSecret",
      label: "App Secret",
      secret: true,
      required: true,
      help: "The Secret from the same Basic Information page",
    },
    {
      key: "scopes",
      label: "Scopes (optional override)",
      extra: true,
      help: "Comma-separated. Leave blank to request the default Accounts API scopes. Only change this if the portal-generated authorize URL uses a different list.",
    },
    {
      key: "videoPublish",
      label: "Video Publish",
      extra: true,
      options: ["on", "off"],
      help: "On (default): also ask for video.publish so TikTok accounts can be switched to Business API (public) publishing. Turn off only if your app doesn't have TikTok Accounts → Video Publish and TikTok shows a scope error.",
    },
    {
      key: "authorizeUrl",
      label: "Authorize URL base (optional)",
      extra: true,
      help: "Default is https://www.tiktok.com/v2/auth/authorize/. Override only if TikTok's generated account-holder authorization URL uses a different base.",
    },
    {
      key: "clientIdParam",
      label: "App ID query parameter (optional)",
      extra: true,
      options: ["client_id", "client_key"],
      help: "Default is client_id, matching the token endpoint. Set client_key only if the portal-generated URL uses that name.",
    },
  ],
  guide: tiktokBusinessGuide,
  validateApp({ clientId, hasSecret }) {
    const errors = [];
    if (clientId.length < 4) errors.push("That does not look like a TikTok App ID.");
    if (!hasSecret) errors.push("The App Secret is required.");
    return errors;
  },
  authorizeUrl: oauth.authorizeUrl,
  callbackCode: oauth.authCodeFromQuery,

  async exchange({ app, redirectUri, code, http }) {
    const tokens = await oauth.exchangeCode({ app, redirectUri, code, http });
    const biz = createBusinessClient({ app, businessApp: app, businessTokens: tokens, http });
    let username = null;
    let displayName = null;
    let avatarUrl = null;
    let isBusinessAccount = null;
    let hasAdvancedAccess = null;
    try {
      const res = await biz.api("/business/get/", {
        method: "GET",
        query: { business_id: tokens.openId, fields: PROFILE_FIELDS },
      });
      const d = res.data?.data ?? res.data ?? {};
      username = d.username ?? null;
      displayName = d.display_name ?? null;
      avatarUrl = d.profile_image ?? null;
      isBusinessAccount = d.is_business_account ?? null;
      hasAdvancedAccess = d.has_advanced_access ?? null;
    } catch {
      // Profile fields need granted scopes; the token's open_id is enough to connect.
    }
    const openId = tokens.openId;
    if (!openId)
      return {
        accounts: [],
        warnings: ["TikTok Accounts API did not return an open_id. Try connecting again."],
      };
    const handle = (username ?? openId).replace(/^@/, "");
    return {
      accounts: [
        {
          platform: "tiktok",
          externalId: openId,
          handle,
          displayName: displayName ?? handle,
          capabilities: ["analytics", "inbox"],
          scopes: tokens.scope,
          tokens,
          meta: {
            businessOpenId: openId,
            avatarUrl,
            isBusinessAccount,
            hasAdvancedAccess,
          },
        },
      ],
    };
  },

  async refresh(ac) {
    return oauth.refreshTokens({
      app: ac.businessApp ?? ac.app,
      tokens: ac.businessTokens ?? ac.tokens,
      http: ac.http,
    });
  },

  async revoke(ac) {
    const tokens = ac.businessTokens ?? ac.tokens;
    const app = ac.businessApp ?? ac.app;
    if (!tokens?.accessToken || !app) return;
    await oauth.revokeToken({ app, tokens, http: ac.http });
  },
};
