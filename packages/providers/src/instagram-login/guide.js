/**
 * Setup guide for the Instagram API with Instagram Login (BYO app). Sources, checked 2026-10-23:
 *  - Create an Instagram app: https://developers.facebook.com/docs/instagram-platform/create-an-instagram-app/
 *  - Instagram use case ("You can only add one setup per app"):
 *    https://developers.facebook.com/docs/development/create-an-app/instagram-use-case
 *  - Business Login: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login/
 *  - Switch to a professional (Creator) account: https://help.instagram.com/502981923235522/
 * Dashboard labels are Meta's and change often; see docs/PLATFORM-NOTES.md.
 */
export const IG_LOGIN_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_comments",
  "instagram_business_manage_insights",
];

export const igLoginGuide = {
  title: "Connect Instagram with Instagram Login (no Facebook Page needed)",
  summary:
    "Sign in with Instagram itself instead of a Facebook Page. You get the same publishing, inbox, analytics and post listing as the Facebook Login connector. It needs its own Meta app, because Meta allows one Instagram setup per app.",
  accountTypes: {
    title: "Personal accounts are not supported",
    body: "The Instagram API only works with professional accounts (Business or Creator). A Creator account is free and you can switch back later. In the Instagram app: go to your profile, tap the menu (Settings and activity), then For professionals > Account type and tools > Switch to professional account. Pick a category, tap Switch, choose Creator, then Next. A private account becomes public when you switch. Meta's help page: https://help.instagram.com/502981923235522/",
  },
  prerequisites: [
    "An Instagram professional account (Creator or Business). It must be public. See the note below if yours is personal.",
    "A Meta developer account: register at https://developers.facebook.com/ if you have not already.",
  ],
  steps: [
    {
      title: "Create a separate app",
      body: 'Open https://developers.facebook.com/apps and click Create app. Choose the use case "Other", then the app type "Business", and add the Instagram product. Use a new app even if you already have one for Facebook Login: Meta allows only one Instagram setup per app.',
    },
    {
      title: "Choose API setup with Instagram login",
      body: "In the app's Instagram use case, open API setup with Instagram login. Add the permissions listed below (instagram_business_basic plus content publish, manage comments and manage insights).",
    },
    {
      title: "Add your Instagram account as a tester",
      body: "Under Generate access tokens, click Add account and sign in with your Instagram account. In Development mode only accounts with a role on the app can connect.",
    },
    {
      title: "Register the redirect URL",
      body: "Under Set up Instagram business login, open Business login settings and add the redirect URL shown on this page to the OAuth redirect URIs, exactly as shown. Save.",
    },
    {
      title: "Copy the Instagram app ID and secret",
      body: "On the same API setup with Instagram login page, copy the Instagram app ID and Instagram app secret. These are not the Facebook App ID and secret from App settings > Basic.",
    },
    {
      title: "Connect",
      body: "Click Connect with Instagram and approve the permissions. If your browser warns about the certificate on localhost, that is this app's own local certificate: choose Advanced, then continue to localhost.",
    },
  ],
  permissions: IG_LOGIN_SCOPES.map((s) => ({ scope: s })),
  docs: [
    "https://developers.facebook.com/docs/instagram-platform/create-an-instagram-app/",
    "https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login/",
    "https://developers.facebook.com/docs/instagram-platform/content-publishing/",
    "https://help.instagram.com/502981923235522/",
  ],
  redirectNote:
    "Meta asks for an https redirect URL, so Unified Social runs a small https listener on this computer for the callback only. It uses a certificate made on this computer, so your browser warns once: choose Advanced, then continue to localhost. Prefer not to? Use “Paste the redirected URL” below.",
  pasteRedirect:
    "If the browser shows an error page after you approve on Instagram, copy the full address from the address bar (it starts with https://localhost and contains code=) and paste it here. The code works once and expires after 1 hour.",
};
