/**
 * Setup steps for a TikTok API for Business (Accounts API) developer app.
 * Official sources (checked 2026-11-19):
 *  - Get started: https://business-api.tiktok.com/portal/docs/get-started/v1.3
 *  - Create a TikTok for Business account: https://business-api.tiktok.com/portal/docs/create-a-tiktok-for-business-account/v1.3
 *  - Register as a developer: https://business-api.tiktok.com/portal/docs/register-as-a-developer/v1.3
 *  - Create a developer app: https://business-api.tiktok.com/portal/docs/create-a-developer-app/v1.3
 *  - Authorization: https://business-api.tiktok.com/portal/docs/accounts-api-authorization/v1.3
 *  - Authentication: https://business-api.tiktok.com/portal/docs/accounts-api-authentication/v1.3
 *
 * This is a separate portal and a separate developer app from Login Kit on
 * developers.tiktok.com. Draft publishing stays on the TikTok (Login Kit) card.
 */

/** Scopes requested on the constructed authorize URL. The Business portal also grants
 *  permissions through the "TikTok Accounts" group on the app; keep these in sync. */
export const TTB_SCOPES = [
  "user.info.basic",
  "user.info.username",
  "user.info.profile",
  "user.info.stats",
  "user.account.type",
  "user.insights",
  "video.list",
  "video.insights",
  "comment.list",
  "comment.list.manage",
];

/** Video Publish (TikTok Accounts → Video Publish on the app): public posts via /business/video/publish/. */
export const TTB_PUBLISH_SCOPE = "video.publish";

/**
 * Scopes for the authorize URL: an explicit override list exactly as given, else the defaults plus
 * video.publish (unless Video Publish is turned off for the app).
 */
export function businessScopesForApp(app) {
  const extra = app?.extra ?? {};
  if (extra.scopes)
    return String(extra.scopes)
      .split(/[\s,]+/)
      .filter(Boolean);
  const base = [...TTB_SCOPES];
  if (extra.videoPublish !== "off") base.push(TTB_PUBLISH_SCOPE);
  return base;
}

export const TTB_SCOPE_REASONS = {
  "user.info.basic": "Identify the authorized TikTok account (display name, profile image).",
  "user.info.username": "Read the @username so we can link this to your existing TikTok account.",
  "user.info.profile": "Read profile link, bio and verification status.",
  "user.info.stats": "Read follower, likes and video counts.",
  "user.account.type":
    "Read whether the account is a Verified Business Account or has Advanced Access.",
  "user.insights":
    "Pull official daily profile insights (views, engagements, followers) for Analytics.",
  "video.list": "List owned public posts so we can load comments and basic post metrics.",
  "video.insights": "Pull official post insights such as watch time and audience, when available.",
  "comment.list": "List comments on your owned organic videos in the Inbox.",
  "comment.list.manage": "Reply to comments on your owned organic videos from the Inbox.",
  "video.publish":
    "Publish videos the team approved in Unified Social publicly to the owned TikTok account (/business/video/publish/).",
};

export const tiktokBusinessGuide = {
  title: "TikTok Accounts API (TikTok API for Business)",
  summary:
    "A separate developer app on business-api.tiktok.com, used for comments and official business insights. Draft publishing stays on the TikTok (Login Kit) card. Connect from https://social.example.com — this API does not accept a 127.0.0.1 redirect.",
  redirectNote:
    "Register this redirect URL exactly, including the trailing slash. TikTok requires https, a trailing slash, and no port. Do not register the 127.0.0.1 Login Kit address here.",
  docs: [
    "https://business-api.tiktok.com/portal/docs/get-started/v1.3",
    "https://business-api.tiktok.com/portal/docs/register-as-a-developer/v1.3",
    "https://business-api.tiktok.com/portal/docs/create-a-developer-app/v1.3",
    "https://business-api.tiktok.com/portal/docs/accounts-api-authorization/v1.3",
    "https://business-api.tiktok.com/portal/docs/accounts-api-authentication/v1.3",
  ],
  permissions: TTB_SCOPES.map((s) => ({ scope: s })),
  steps: [
    {
      title: "Create a TikTok for Business account",
      body: "Open https://business-api.tiktok.com/portal and sign up (this is not developers.tiktok.com). Use a company-domain email; TikTok recommends a shared alias such as developers+tiktok@company.com.",
    },
    {
      title: "Become a Developer",
      body: "After you log in, click Become a Developer. Communication email must be a verified company-domain email (personal or temporary addresses are rejected). Pick your company type (Technology Company, Direct Advertiser, or Agency), a company name that matches your email domain or website, and a public company-owned website with product/company information visible without a login. TikTok cannot onboard personal accounts or individual developers. Profile review takes about three business days.",
    },
    {
      title: "Complete the Accounts API Access Application Form",
      body: "Since 20 March 2026, you must complete the Accounts API Access Application Form (linked from the Accounts API docs, for example https://business-api.tiktok.com/portal/docs/accounts-api/v1.3) before you submit a new developer app or request a scope increase that includes the “TikTok Accounts” permission. Give a clear, accurate use case: in-house management of your owned TikTok account, comment moderation, and official profile/post insights. Do not describe influencer discovery or downloading/migrating media.",
    },
    {
      title: "Create a developer app and register the redirect URL",
      body: "In My Apps, click Create an App. This is a new app, not your Login Kit app. Name it (for example “Unified Social”), describe intended uses and that access is internal only, and register the redirect URL shown on this page exactly (https, trailing slash, no port). Under Scope of permission, select the TikTok Accounts group: Account User, Get Account Media, Account Comment → Get Business Comment, and Account Comment → Manage Account Comment, plus Video Publish if you want to publish public posts from Unified Social (Business API posting mode). Upload an app logo (JPG, JPEG or PNG, at most 512×512) or authorization will show an error. App review takes two to three business days.",
    },
    {
      title: "Verify the media domain (only for Business API publishing)",
      body: "TikTok downloads Business API videos from Unified Social's public media links (https://social.example.com/m/…), and only from a verified URL property. In the TikTok account row's Posting setting choose Business API (public), click Add domain to get the DNS TXT value, add it as a TXT record on the domain, then click Check verification. Verifying the domain also covers its subdomains.",
    },
    {
      title: "Turn on Analytics in the TikTok app",
      body: "On the TikTok account you will connect, publish at least one video if you have not already, then open Analytics in the mobile TikTok app and tap Turn On. Official insights are only available for metrics you can already see in TikTok Analytics. Some metrics lag 24–48 hours.",
    },
    {
      title: "Paste the App ID and Secret, then connect",
      body: "From My Apps → App Detail → Basic Information, copy the App ID and Secret into the fields on this page, save, then Connect. Approve the permissions on TikTok. If an account with the same @username is already connected through Login Kit, this attaches comments and insights to it and does not replace your draft-publishing login. Connect from https://social.example.com (not 127.0.0.1).",
    },
  ],
  pasteRedirect:
    "If the browser shows an error page after you approve on TikTok, copy the full address from the address bar (it starts with https://social.example.com and contains auth_code= or code=) and paste it here. The code works once and expires in 10 minutes.",
  notes: [
    "This is a separate portal and app from Desktop Login Kit on developers.tiktok.com.",
    "The redirect URL must be https, end with a trailing slash, and must not include a port.",
    "Draft publishing stays on the TikTok (Login Kit) Setup card.",
    "The authorize URL is constructed from documented pieces (client_id, redirect_uri, state, scope). The Business portal also shows a generated “TikTok account holder authorization URL”; if a constructed sign-in fails after approval, the App ID field extras below can adjust the authorize URL format.",
  ],
};
