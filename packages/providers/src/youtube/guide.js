/**
 * Setup steps the owner follows in Google Cloud to connect YouTube.
 * Official sources (checked 2026-11-15):
 *  - OAuth 2.0: https://developers.google.com/identity/protocols/oauth2
 *  - Sensitive scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
 *  - Upload guide (Desktop + http://localhost): https://developers.google.com/youtube/v3/guides/uploading_a_video
 *  - Data API: https://developers.google.com/youtube/v3/getting-started
 *  - Analytics API: https://developers.google.com/youtube/analytics
 *  - Quota: https://developers.google.com/youtube/v3/determine_quota_cost
 */
export const YT_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.force-ssl",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

export const YT_SCOPE_REASONS = {
  "https://www.googleapis.com/auth/youtube.upload":
    "Upload long-form videos and Shorts, set metadata, and set a custom thumbnail.",
  "https://www.googleapis.com/auth/youtube.force-ssl":
    "List the channel's videos, read comment threads, reply, and moderate comments (hold / approve / reject).",
  "https://www.googleapis.com/auth/yt-analytics.readonly":
    "Read daily views, watch time, subscribers, likes, comments and shares for the Analytics dashboard.",
};

/** Well-known assignable YouTube category IDs (from videoCategories.list, US). */
export const YT_CATEGORIES = [
  { id: "1", title: "Film & Animation" },
  { id: "2", title: "Autos & Vehicles" },
  { id: "10", title: "Music" },
  { id: "15", title: "Pets & Animals" },
  { id: "17", title: "Sports" },
  { id: "19", title: "Travel & Events" },
  { id: "20", title: "Gaming" },
  { id: "22", title: "People & Blogs" },
  { id: "23", title: "Comedy" },
  { id: "24", title: "Entertainment" },
  { id: "25", title: "News & Politics" },
  { id: "26", title: "Howto & Style" },
  { id: "27", title: "Education" },
  { id: "28", title: "Science & Technology" },
  { id: "29", title: "Nonprofits & Activism" },
];

export const youtubeGuide = {
  title: "YouTube (your own Google Cloud project)",
  summary:
    "Create a Google Cloud project, enable the YouTube APIs, and register an OAuth client. Unified Social stores only the client ID and secret you paste here; uploads and comments go to your channel.",
  docs: [
    "https://developers.google.com/youtube/v3/getting-started",
    "https://developers.google.com/identity/protocols/oauth2/native-app",
    "https://developers.google.com/identity/protocols/oauth2/web-server",
    "https://support.google.com/cloud/answer/15544987",
  ],
  permissions: YT_SCOPES.map((s) => ({ scope: s })),
  steps: [
    {
      title: "Create a Google Cloud project",
      body: "Open https://console.cloud.google.com/ and create a project (or pick an existing one) that you own.",
    },
    {
      title: "Enable the APIs",
      body: "In APIs & Services → Library, enable YouTube Data API v3 and YouTube Analytics API for this project.",
    },
    {
      title: "Configure the OAuth consent screen (External, then publish)",
      body: "APIs & Services → OAuth consent screen. User type: External. App name e.g. Unified Social (local). Add your email as a developer contact. Because this app uses sensitive YouTube scopes, publish the consent screen and complete Google's verification (do not leave it in Testing: Testing refresh tokens expire after 7 days). In the verification form, justify each scope: youtube.upload (upload videos and Shorts), youtube.force-ssl (comments, replies and moderation on your videos), yt-analytics.readonly (channel analytics). This is a local app used by you (and anyone you invite on this PC); it is not a public cloud service.",
    },
    {
      title: "Create an OAuth client",
      body: "APIs & Services → Credentials → Create credentials → OAuth client ID. Application type: Desktop app, or Web application. If you choose Web application, add these Authorized redirect URIs exactly: http://127.0.0.1:4777/oauth/youtube/callback and http://localhost:4777/oauth/youtube/callback (only needed if you switch the redirect host below). Desktop clients also accept the loopback redirect. Copy the Client ID and Client secret into the fields on this page.",
    },
    {
      title: "Connect your channel(s)",
      body: "Save the keys, then Connect. Sign in with the Google account that owns the YouTube channel. If that Google account has more than one channel (including Brand Accounts), pick the ones to add to this workspace.",
    },
  ],
  pasteRedirect:
    "If the browser shows an error page after you approve on Google, copy the full address from the address bar (it starts with http://127.0.0.1 and contains code=) and paste it here. The code works once.",
  notes: [
    "Redirect URI (register this): http://127.0.0.1:4777/oauth/youtube/callback",
    "Optional alias: http://localhost:4777/oauth/youtube/callback",
    "Default quota is free: 100 videos.insert uploads per day, and 10,000 units per day for all other Data API methods, resetting at midnight Pacific Time. Unified Social tracks usage locally and will refuse a call that would go over, with a clear error. Request a quota increase in Google Cloud only if you outgrow that.",
    "Community posts are not available through YouTube's API; create those on YouTube itself.",
    "Live chat is not connected in this version.",
  ],
};
