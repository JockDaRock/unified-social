import { YT_SCOPES, youtubeGuide } from "./guide.js";
import * as oauth from "./oauth.js";
import { createYoutubeClient } from "./client.js";

/**
 * YouTube connector: BYO Google Cloud OAuth client, loopback redirect on port 4777.
 * One Google sign-in can yield several channels (Brand Accounts); the picker connects
 * each selected channel into the workspace.
 */
export const youtubeConnector = {
  id: "youtube",
  name: "YouTube",
  appPlatform: "youtube",
  accountPlatforms: ["youtube"],
  redirect: {
    defaultHost: "127.0.0.1",
    hosts: ["127.0.0.1", "localhost"],
    path: "/oauth/youtube/callback",
  },
  usesPkce: true,
  supportsPastedRedirect: true,
  scopes: YT_SCOPES,
  appFields: [
    {
      key: "clientId",
      label: "OAuth client ID",
      required: true,
      help: "Google Cloud → APIs & Services → Credentials → OAuth client ID",
    },
    {
      key: "clientSecret",
      label: "OAuth client secret",
      secret: true,
      required: true,
      help: "Required for both Desktop and Web clients",
    },
  ],
  guide: youtubeGuide,
  validateApp({ clientId, hasSecret }) {
    const errors = [];
    if (clientId.length < 10) errors.push("That does not look like a Google OAuth client ID.");
    if (!hasSecret) errors.push("The OAuth client secret is required.");
    return errors;
  },
  authorizeUrl: oauth.authorizeUrl,

  async exchange({ app, redirectUri, code, codeVerifier, http }) {
    const tokens = await oauth.exchangeCode({ app, redirectUri, code, codeVerifier, http });
    const yt = createYoutubeClient({ app, tokens, http });
    const res = await yt.api("channels.list", "/channels", {
      query: { part: "snippet,contentDetails,status", mine: "true", maxResults: "50" },
    });
    const items = res.data?.items ?? [];
    if (!items.length)
      return {
        accounts: [],
        warnings: [
          "This Google account has no YouTube channel yet. Create a channel on YouTube, then connect again.",
        ],
      };
    const warnings = [];
    if (!tokens.refreshToken)
      warnings.push(
        "Google did not return a refresh token. Reconnect after publishing the OAuth consent screen (Testing mode expires refresh tokens in 7 days) and make sure you used prompt=consent.",
      );
    const accounts = items.map((ch) => {
      const sn = ch.snippet ?? {};
      const handle = sn.customUrl ? String(sn.customUrl).replace(/^@/, "") : ch.id;
      return {
        platform: "youtube",
        externalId: ch.id,
        handle,
        displayName: sn.title ?? handle,
        capabilities: ["publish", "comments", "analytics", "native_schedule"],
        scopes: tokens.scope,
        tokens,
        meta: {
          channelId: ch.id,
          uploadsPlaylist: ch.contentDetails?.relatedPlaylists?.uploads ?? null,
          thumbnails: sn.thumbnails ?? null,
        },
        warnings: [],
      };
    });
    return { accounts, warnings };
  },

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
