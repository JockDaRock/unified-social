/**
 * Setup guides for the two LinkedIn apps. Sources, checked 2026-10-23:
 *  - Sign In with LinkedIn using OpenID Connect (self-serve product; openid profile email):
 *    https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2
 *  - Share on LinkedIn (self-serve product; w_member_social):
 *    https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin
 *  - Quick start (create a LinkedIn Page, create an app, Products tab, access form, Auth tab):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/quick-start
 *  - Community Management API (request it on a NEW app with no other products; r_member_social
 *    is closed): https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview
 *  - Tiers and permissions: https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access
 *  - App review requirements: https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review
 * Developer Portal labels are LinkedIn's and change; see docs/PLATFORM-NOTES.md.
 */

/** Personal app: Share on LinkedIn + Sign In with LinkedIn using OpenID Connect. */
export const LI_PERSONAL_SCOPES = ["openid", "profile", "w_member_social"];

/**
 * Community Management API permissions this app can use (r_1st_connections_size is granted too
 * but not needed). The user ticks the ones their app's Auth tab lists.
 */
export const LI_CMA_SCOPE_OPTIONS = [
  "r_basicprofile",
  "w_member_social",
  "w_member_social_feed",
  "r_organization_social",
  "r_organization_social_feed",
  "w_organization_social",
  "w_organization_social_feed",
  "rw_organization_admin",
  "r_organization_followers",
  "r_member_postAnalytics",
  "r_member_profileAnalytics",
];

const DOCS_COMMON = [
  "https://www.linkedin.com/developers/apps",
  "https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow",
  "https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits",
];

const PASTE =
  "If the browser shows an error page after you approve on LinkedIn, copy the full address from the address bar (it starts with http://localhost and contains code=) and paste it here. The code works once and expires after 30 minutes.";

const REDIRECT_NOTE =
  "LinkedIn's docs say redirect URLs should use https, but LinkedIn's own OAuth sample app registers http://localhost:8080, so a local http URL is used here. If the Developer Portal refuses it, try the 127.0.0.1 variant (Redirect host, below). If the browser can't reach it after you approve, use “Paste the redirected URL”.";

export const linkedinPersonalGuide = {
  title: "Connect your LinkedIn profile",
  summary:
    "Post to your own LinkedIn profile (text, links, images and video), scheduled by Unified Social. It uses LinkedIn's free self-serve products, so there is nothing to wait for. Company Pages, comments and analytics need the separate Community Management app (LinkedIn Pages card in Setup).",
  accountTypes: {
    title: "Personal profile: publishing only",
    body: "LinkedIn doesn't let apps read a member's own posts or comments (the r_member_social permission is closed to new apps), so your profile has no Inbox here. Profile analytics need the Community Management API: connect your profile through the LinkedIn Pages (Community Management) app instead once it is approved. Docs: https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview",
  },
  prerequisites: [
    "A LinkedIn account. LinkedIn asks you to link every developer app to a LinkedIn Page; create a free Page at https://www.linkedin.com/company/setup/new/ if you don't admin one.",
  ],
  steps: [
    {
      title: "Create an app",
      body: "Open https://www.linkedin.com/developers/apps and click Create app. Enter an app name (it must not contain “LinkedIn”), pick your LinkedIn Page, upload a logo, accept the legal agreement and click Create app.",
    },
    {
      title: "Verify the app with your Page",
      body: "On the app's Settings tab, click Verify next to the Page and open the link it gives you while signed in as a Page admin, then click Verify.",
    },
    {
      title: "Add the two free products",
      body: "On the Products tab, click Request access on “Share on LinkedIn” and on “Sign In with LinkedIn using OpenID Connect”. Both are approved instantly.",
    },
    {
      title: "Register the redirect URL",
      body: "On the Auth tab, under OAuth 2.0 settings, click the pencil next to Authorized redirect URLs for your app, add the redirect URL shown on this page exactly, and click Update. The Auth tab's OAuth 2.0 scopes list should now show openid, profile, email and w_member_social.",
    },
    {
      title: "Copy the Client ID and secret",
      body: "Still on the Auth tab, copy the Client ID and the Primary Client Secret into this page and save.",
    },
    {
      title: "Connect",
      body: "Click Connect with LinkedIn and approve. Access lasts 60 days; Unified Social shows “Needs reconnect” a week before it ends so you can sign in again.",
    },
  ],
  permissions: LI_PERSONAL_SCOPES.map((s) => ({ scope: s })),
  docs: [
    "https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin",
    "https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2",
    "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api",
    ...DOCS_COMMON,
  ],
  redirectNote: REDIRECT_NOTE,
  pasteRedirect: PASTE,
};

export const linkedinCmaGuide = {
  title: "Connect LinkedIn Pages (Community Management API)",
  summary:
    "Publish to the LinkedIn Pages you administer, read and answer their comments and mentions as the Page, and collect Page analytics. Your personal profile can come along in the same sign-in. This needs LinkedIn's Community Management API, which LinkedIn reviews and grants only to registered organizations, on its own separate app.",
  accountTypes: {
    title: "Needs Community Management API approval",
    body: "LinkedIn approves this API only for registered legal organizations, on a new app that has no other products, after an access form (business email, legal name, registered address, website and privacy policy). Approval starts at the Development tier: 500 API calls per app and 100 per member per day, and the integration must be finished within 12 months. Until approval, Pages show “needs Community Management API approval” instead of failing. Your personal profile works today with the other LinkedIn app. Docs: https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access",
  },
  prerequisites: [
    "Super admin of the LinkedIn Page(s) you want to manage (Page admin roles are set on LinkedIn, not through the API).",
    "A registered legal organization with a business email address, website and privacy policy (LinkedIn's access form asks for them).",
  ],
  steps: [
    {
      title: "Create a second, separate app",
      body: "Open https://www.linkedin.com/developers/apps and click Create app. Use a new app, not the one for your profile: LinkedIn grants the Community Management API only to apps with no other products. Link it to your company's LinkedIn Page, add a logo and create it.",
    },
    {
      title: "Verify the app with your Page",
      body: "On the Settings tab, click Verify and have a super admin of the Page open the verification link and confirm.",
    },
    {
      title: "Request the Community Management API",
      body: "On the Products tab, click Request access on “Community Management API” and complete the access form (organization's legal name, registered address, business email, website, privacy policy and use case, e.g. “publish to and manage comments on our own Pages, plus Page analytics”). Verify the business email when LinkedIn emails you.",
    },
    {
      title: "Wait for Development tier approval",
      body: "LinkedIn reviews the request. Once approved, the Auth tab's OAuth 2.0 scopes list shows the Community Management permissions (r_organization_social, w_organization_social, rw_organization_admin and more).",
    },
    {
      title: "Register the redirect URL and copy the keys",
      body: "On the Auth tab, add the redirect URL shown on this page under Authorized redirect URLs for your app, then copy the Client ID and Primary Client Secret here.",
    },
    {
      title: "Tick the permissions your app has",
      body: "Below, tick exactly the scopes listed on your app's Auth tab and save. Unified Social requests only those; LinkedIn rejects a sign-in that asks for a scope the app lacks.",
    },
    {
      title: "Connect and pick Pages",
      body: "Click Connect, approve, then choose the Pages (and your profile) to add. One sign-in covers every Page where you are an administrator.",
    },
    {
      title: "Later: Standard tier",
      body: "For more than 500 calls a day, request the Standard tier from the Products tab: LinkedIn asks for a screen recording of the app, test credentials and a product overview. Docs: https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review",
    },
  ],
  permissions: LI_CMA_SCOPE_OPTIONS.map((s) => ({ scope: s })),
  docs: [
    "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview",
    "https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access",
    "https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review",
    "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role",
    "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/comments-api",
    "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics",
    ...DOCS_COMMON,
  ],
  redirectNote: REDIRECT_NOTE,
  pasteRedirect: PASTE,
};
