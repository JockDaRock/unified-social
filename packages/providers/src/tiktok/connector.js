import { TT_SCOPES, tiktokGuide } from "./guide.js";
import * as oauth from "./oauth.js";
import { createTikTokClient } from "./client.js";

export const tiktokConnector = {
  id: "tiktok",
  name: "TikTok",
  appPlatform: "tiktok",
  accountPlatforms: ["tiktok"],
  redirect: {
    defaultHost: "127.0.0.1",
    hosts: ["127.0.0.1"],
    path: "/oauth/tiktok/callback",
    // Login Kit for Desktop only accepts http://127.0.0.1 redirects, so no public (https) URL.
    publicOk: false,
  },
  usesPkce: true,
  supportsPastedRedirect: true,
  scopes: TT_SCOPES,
  appFields: [
    {
      key: "clientId",
      label: "Client Key",
      required: true,
      help: "TikTok Developer Portal → your app → Client Key",
    },
    {
      key: "clientSecret",
      label: "Client Secret",
      secret: true,
      required: true,
      help: "Required for the token exchange",
    },
    {
      key: "directPost",
      label: "Direct Post",
      extra: true,
      options: ["off", "on"],
      help: "(default) or On: also request the video.publish scope, so accounts can use Direct Post (Direct Post and video.publish must be on for the app in the TikTok developer portal). Set Off only if the app doesn't have video.publish and TikTok shows a scope error when connecting.",
    },
  ],
  guide: tiktokGuide,
  validateApp({ clientId, hasSecret }) {
    const errors = [];
    if (clientId.length < 8) errors.push("That does not look like a TikTok Client Key.");
    if (!hasSecret) errors.push("The Client Secret is required.");
    return errors;
  },
  authorizeUrl: oauth.authorizeUrl,

  async exchange({ app, redirectUri, code, codeVerifier, http }) {
    const tokens = await oauth.exchangeCode({ app, redirectUri, code, codeVerifier, http });
    const tt = createTikTokClient({ app, tokens, http });
    const res = await tt.api(
      "/v2/user/info/?fields=open_id,union_id,avatar_url,display_name,username",
    );
    const user = res.data?.data?.user ?? res.data?.user ?? {};
    const openId = user.open_id ?? tokens.openId;
    if (!openId)
      return {
        accounts: [],
        warnings: ["TikTok did not return a user. Try connecting again."],
      };
    const handle = (user.username ?? openId).replace(/^@/, "");
    return {
      accounts: [
        {
          platform: "tiktok",
          externalId: openId,
          handle,
          displayName: user.display_name ?? handle,
          capabilities: ["publish", "private_draft", "analytics"],
          scopes: tokens.scope,
          tokens,
          meta: {
            openId,
            unionId: user.union_id ?? null,
            avatarUrl: user.avatar_url ?? null,
          },
        },
      ],
    };
  },
};
