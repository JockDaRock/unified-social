/**
 * Setup steps for a TikTok developer app (Desktop Login Kit + Content Posting inbox upload).
 * Official sources (checked 2026-11-15):
 *  - Login Kit: https://developers.tiktok.com/doc/login-kit-desktop
 *  - Content Posting API (upload to inbox): https://developers.tiktok.com/doc/content-posting-api-get-started
 *  - Direct Post / inbox difference: https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
 *  - Display API: https://developers.tiktok.com/doc/tiktok-api-v2-introduction
 *  - Business Accounts API: application required; built behind a feature flag.
 */

export const TT_SCOPES = [
  "user.info.basic",
  "user.info.profile",
  "user.info.stats",
  "video.list",
  "video.upload",
];

/** Added to the OAuth request when Direct Post is turned on for the TikTok app (Setup → TikTok). */
export const TT_DIRECT_SCOPE = "video.publish";

/** The scopes to request for an app: its custom list, or the defaults, plus video.publish unless Direct Post is off. */
export function scopesForApp(app, account = null) {
  const base = String(app?.extra?.scopes || TT_SCOPES.join(","))
    .split(/[\s,]+/)
    .filter(Boolean);
  // Ask for video.publish unless Direct Post is explicitly "off"; reconnecting an account that is
  // set to Direct Post always asks for it.
  let meta = account?.meta ?? {};
  if (typeof meta === "string") {
    try {
      meta = JSON.parse(meta || "{}");
    } catch {
      meta = {};
    }
  }
  const accountDirect = meta?.tiktokPostMode === "direct";
  if ((app?.extra?.directPost !== "off" || accountDirect) && !base.includes(TT_DIRECT_SCOPE))
    base.push(TT_DIRECT_SCOPE);
  return base;
}

export const TT_SCOPE_REASONS = {
  "user.info.basic":
    "Identify the TikTok user (open_id, display name, avatar) after Desktop login.",
  "user.info.profile": "Show the @username in Unified Social and on the accounts page.",
  "user.info.stats":
    "Read the account's follower, likes and video counts (user/info follower_count, likes_count, video_count) for the Analytics dashboard.",
  "video.list": "List the account's public videos and public metrics for the Analytics dashboard.",
  "video.upload":
    "Upload a video to the user's TikTok inbox as a draft (Content Posting FILE_UPLOAD).",
  "video.publish":
    "Direct Post: publish a video the user approved in Unified Social straight to their TikTok profile, with the privacy, interaction and disclosure settings they chose (Content Posting API Direct Post). Requested only when Direct Post is turned on.",
};

export const tiktokGuide = {
  title: "TikTok (your own Desktop Login Kit app)",
  summary:
    "Create a TikTok developer app, enable Desktop Login Kit and the Content Posting API, and register a loopback redirect. Publishing from Unified Social sends a draft to the TikTok inbox by default — you finish the post in the TikTok app. Direct Post (publish straight to the profile) is optional: turn it on for the app, add the video.publish scope, reconnect, and switch the account to Direct in Setup. Until TikTok audits the app, Direct Post only works for private accounts and posts are visible to the creator only.",
  docs: [
    "https://developers.tiktok.com/doc/login-kit-desktop",
    "https://developers.tiktok.com/doc/content-posting-api-get-started",
    "https://developers.tiktok.com/doc/tiktok-api-v2-introduction",
    "https://developers.tiktok.com/doc/content-posting-api-reference-direct-post",
    "https://developers.tiktok.com/doc/content-sharing-guidelines",
  ],
  permissions: TT_SCOPES.map((s) => ({ scope: s })),
  steps: [
    {
      title: "Create a TikTok developer account and app",
      body: "Open https://developers.tiktok.com/apps and create an app you own. Note the Client Key and Client Secret.",
    },
    {
      title: "Configure Desktop Login Kit",
      body: "Add the Login Kit product. Login platforms: Desktop. Redirect URI (exact): http://127.0.0.1:4777/oauth/tiktok/callback. Desktop Login Kit requires a 127.0.0.1 URI with an explicit port and PKCE; do not use localhost or a public HTTPS URL for this app. Request the scopes user.info.basic, user.info.profile, user.info.stats, video.list and video.upload, and justify each one. (Connected before user.info.stats was added? Reconnect TikTok once so follower counts can be read.)",
    },
    {
      title: "Enable Content Posting (upload to inbox)",
      body: "Add the Content Posting API product. By default this build uses the inbox/draft path (video.upload / post/publish/inbox/video/init), which needs no audit.",
    },
    {
      title: "Optional: Direct Post",
      body: "In the Content Posting API settings turn on Direct Post and add the video.publish scope (an app that is already live needs a new revision submitted for review). Then set Direct Post to 'on' in Setup → TikTok, reconnect the account, and switch the account's posting mode to Direct. Until TikTok audits the app (https://developers.tiktok.com/application/content-posting-api), the account must be private when posting and every post is visible to the creator only (SELF_ONLY).",
    },
    {
      title: "Paste the keys and connect",
      body: "Save the Client Key and Client Secret in Setup → TikTok, then Connect. Sign in on TikTok and approve the scopes. After a publish, open the TikTok app and finish the draft in your inbox.",
    },
    {
      title: "Comments and official insights: TikTok Accounts API",
      body: "Draft publishing uses this Login Kit app. Comments and official business insights use a separate developer app on business-api.tiktok.com. After TikTok approves that app, open Setup → TikTok Accounts API, paste the App ID and Secret, and connect from https://social.example.com. It attaches to this same TikTok account and does not replace this login.",
    },
  ],
  pasteRedirect:
    "If the browser shows an error page after you approve on TikTok, copy the full address from the address bar (it starts with http://127.0.0.1 and contains code=) and paste it here. The code works once.",
  notes: [
    "Redirect URI (register this exactly): http://127.0.0.1:4777/oauth/tiktok/callback",
    "Publishing means 'sent to TikTok inbox — finish in the TikTok app'. The board shows that status in the Published column.",
    "Comments and official insights: Setup → TikTok Accounts API (business-api.tiktok.com), not this Login Kit card.",
  ],
};
