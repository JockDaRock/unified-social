/**
 * Plain-language setup guide for the user's own Meta app (BYO keys).
 * Sources (checked 2026-10-21):
 *  - Facebook Login manual flow: https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
 *  - Facebook Login for Business: https://developers.facebook.com/docs/facebook-login/facebook-login-for-business
 *  - Long-lived tokens: https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
 *  - Pages API posts: https://developers.facebook.com/docs/pages-api/posts
 *  - IG content publishing: https://developers.facebook.com/docs/instagram-platform/content-publishing
 * Items marked (unverified) are not confirmed by an official doc page; see docs/PLATFORM-NOTES.md.
 */
export const META_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_engagement",
  "pages_read_user_content",
  "read_insights",
  "business_management",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_comments",
  "instagram_manage_insights",
];

export const metaGuide = {
  title: "Connect Facebook Pages and Instagram (your own Meta app)",
  summary:
    "Unified Social talks to Meta with an app that YOU create and own. Your keys stay on this computer, encrypted. One Meta app covers both your Facebook Pages and the Instagram professional accounts linked to them.",
  prerequisites: [
    "A Facebook account that has full control (or the Create content, Manage and Moderate tasks) on each Page you want to manage.",
    "For Instagram: an Instagram professional account (Business or Creator) linked to one of those Facebook Pages.",
    "A Meta developer account: register at https://developers.facebook.com/ if you have not already.",
  ],
  steps: [
    {
      title: "Create the app",
      body: 'Open https://developers.facebook.com/apps and click Create app. Pick the Business app type or the use cases for managing Pages and Instagram content (Meta\'s exact wording of these choices changes; this label is unverified). Name it something like "Unified Social (personal)".',
    },
    {
      title: "Add Facebook Login for Business",
      body: "In the app dashboard, add the Facebook Login for Business product (plain Facebook Login also works). Open its Settings.",
    },
    {
      title: "Register the redirect URI",
      body: 'Under Valid OAuth Redirect URIs, add exactly the redirect URI shown on this page, then save. Meta says redirect URIs must match exactly. Meta\'s dashboard notes that localhost redirects are allowed automatically while the app is in Development mode (unverified: this comes from the dashboard tooltip, not a docs page). If Meta rejects the URI, switch the redirect host to 127.0.0.1 below, or use the "Paste a token" fallback.',
    },
    {
      title: "Optional: create a configuration",
      body: "Facebook Login for Business uses configurations. Under Facebook Login for Business > Configurations, create one with a User access token and the permissions listed below, then paste its Configuration ID here. Without one, Unified Social sends the permission list as a scope parameter (Meta allows this but does not recommend it).",
    },
    {
      title: "Copy the App ID and App Secret",
      body: "Go to App settings > Basic. Copy the App ID and the App Secret (click Show) into the form below. The secret is stored only in Unified Social's encrypted vault.",
    },
    {
      title: "Stay in Development mode",
      body: "For your own Pages and Instagram accounts you can leave the app in Development mode. Your Facebook account is an admin of the app because you created it, and Standard Access covers accounts with a role on the app. You only need App Review and Advanced Access to manage Pages or accounts belonging to people who have no role on your app.",
    },
    {
      title: "Connect",
      body: "Click Connect with Facebook, approve every Page and Instagram account you want, then choose which ones to add.",
    },
  ],
  permissions: META_SCOPES.map((s) => ({ scope: s })),
  docs: [
    "https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow",
    "https://developers.facebook.com/docs/facebook-login/facebook-login-for-business",
    "https://developers.facebook.com/docs/pages-api/posts",
    "https://developers.facebook.com/docs/instagram-platform/content-publishing",
  ],
  fallback:
    "Paste a token: in Graph API Explorer (https://developers.facebook.com/tools/explorer/), select your app, add the permissions above, click Generate Access Token and paste the User token here. Unified Social exchanges it for a long-lived token using your app secret.",
};
