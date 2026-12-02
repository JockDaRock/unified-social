/**
 * Setup guide for the user's own X developer app (BYO keys).
 * Sources (checked 2026-10-21):
 *  - Developer apps: https://docs.x.com/fundamentals/developer-apps
 *  - OAuth 2.0 PKCE: https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token
 *  - Pricing: https://docs.x.com/x-api/getting-started/pricing
 */
export const X_SCOPES = [
  "tweet.read",
  "tweet.write",
  "users.read",
  "offline.access",
  "media.write",
];

export const xGuide = {
  title: "Connect X (your own developer app)",
  summary:
    "X API access is pay-per-use and billed to YOUR X developer account. Unified Social estimates each call's cost and stops calling once your monthly cap (set below) is reached.",
  prerequisites: [
    "An X account, and a developer account at https://console.x.com with pay-per-use credits or billing set up.",
  ],
  steps: [
    {
      title: "Create the app",
      body: "Go to https://console.x.com, sign in and click Create App. Enter a name, description and use case.",
    },
    {
      title: "Turn on OAuth 2.0",
      body: "In the app's authentication settings, enable OAuth 2.0 and set permissions to Read and write (the exact name of this settings screen is unverified). Pick an app type. Native App is a public client and uses PKCE only, with no secret. Web App or Automated App/Bot is a confidential client and gives you a Client Secret.",
    },
    {
      title: "Register the callback URL",
      body: 'Add the callback URL shown on this page to the app\'s callback URL allowlist, exactly as shown. X requires http://127.0.0.1, not localhost, for local development. If it does not match, X shows "Callback URL not approved for this client application."',
    },
    {
      title: "Copy the OAuth 2.0 Client ID (and Client Secret)",
      body: "In Keys and tokens, copy the OAuth 2.0 Client ID, not the API Key. For a confidential app, also copy the Client Secret. X shows credentials only once. The secret is stored only in Unified Social's encrypted vault.",
    },
    {
      title: "Set your monthly cap",
      body: "Choose a monthly spending cap. Unified Social estimates the cost of every call from X's published per-request prices and blocks calls that would go over the cap. X's own billing is authoritative, so also set a spending limit in the X Developer Console.",
    },
    {
      title: "Connect",
      body: "Click Connect with X and approve. Unified Social asks for: tweet.read, tweet.write, users.read, offline.access (so it can refresh the 2-hour access token) and media.write.",
    },
  ],
  permissions: X_SCOPES.map((s) => ({ scope: s })),
  docs: [
    "https://docs.x.com/fundamentals/developer-apps",
    "https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token",
    "https://docs.x.com/x-api/getting-started/pricing",
  ],
};
