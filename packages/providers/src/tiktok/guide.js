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

export const TT_SCOPE_REASONS = {
  "user.info.basic":
    "Identify the TikTok user (open_id, display name, avatar) after Desktop login.",
  "user.info.profile": "Show the @username in Unified Social and on the accounts page.",
  "user.info.stats":
    "Read the account's follower, likes and video counts (user/info follower_count, likes_count, video_count) for the Analytics dashboard.",
  "video.list": "List the account's public videos and public metrics for the Analytics dashboard.",
  "video.upload":
    "Upload a video to the user's TikTok inbox as a draft (Content Posting FILE_UPLOAD).",
};

export const tiktokGuide = {
  title: "TikTok (your own Desktop Login Kit app)",
  summary:
    "Create a TikTok developer app, enable Desktop Login Kit and the Content Posting API, and register a loopback redirect. Publishing from Unified Social sends a draft to the TikTok inbox — you finish the post in the TikTok app. Direct Post (publish on TikTok without the inbox) needs a separate audit and is not in this build.",
  docs: [
    "https://developers.tiktok.com/doc/login-kit-desktop",
    "https://developers.tiktok.com/doc/content-posting-api-get-started",
    "https://developers.tiktok.com/doc/tiktok-api-v2-introduction",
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
      body: "Add the Content Posting API product. This build uses the unaudited inbox/draft path (video.upload / post/publish/inbox/video/init). Direct Post is audited and often refused for utility tools; it is not used here.",
    },
    {
      title: "Paste the keys and connect",
      body: "Save the Client Key and Client Secret in Setup → TikTok, then Connect. Sign in on TikTok and approve the scopes. After a publish, open the TikTok app and finish the draft in your inbox.",
    },
    {
      title: "Comments and official insights: TikTok Accounts API",
      body: "Draft publishing uses this Login Kit app. Comments and official business insights use a separate developer app on business-api.tiktok.com. After TikTok approves that app, open Setup → TikTok Accounts API, paste the App ID and Secret, and connect from your public HTTPS address (internet mode). It attaches to this same TikTok account and does not replace this login.",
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
