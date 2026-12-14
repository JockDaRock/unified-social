# TikTok setup (Desktop Login Kit + inbox drafts)

Checked against official TikTok docs on **2026-11-15**. Unified Social uses _your_ TikTok
developer app. Tokens stay in the local vault on this computer.

## Redirect URI to register

Register this **exact** Redirect URI on the Login Kit (Desktop) product:

- `http://127.0.0.1:4777/v1/oauth/tiktok/callback`

Desktop Login Kit requires `http://127.0.0.1` with an explicit port and PKCE. Do not use
`localhost` or a public HTTPS URL for this app.

## Steps in the TikTok developer portal

1. Open [TikTok Developer apps](https://developers.tiktok.com/apps) and create an app you own.
2. Add the **Login Kit** product.
   - Login platforms: **Desktop**.
   - Redirect URI: `http://127.0.0.1:4777/v1/oauth/tiktok/callback`.
   - Request and justify these scopes:
     - `user.info.basic` — identify the user after login.
     - `user.info.profile` — show the @username in Unified Social.
     - `user.info.stats` — follower, likes and video counts (`user/info` `follower_count`,
       `likes_count`, `video_count`) for Analytics. Accounts connected before this scope was
       added keep syncing views; Analytics shows "Reconnect TikTok to grant user.info.stats"
       until you reconnect once.
     - `video.list` — list public videos and public metrics for Analytics.
     - `video.upload` — upload a video to the user's TikTok inbox as a draft.
3. Add the **Content Posting API** product. This build uses the unaudited **upload-to-inbox**
   path (`/v2/post/publish/inbox/video/init/` with `FILE_UPLOAD` and chunked PUT). Direct Post
   (publish on TikTok without the inbox) needs a separate audit and is often refused for utility
   tools; it is not used here.
4. Copy the **Client Key** and **Client Secret** into Setup → TikTok, then Connect.

## What “Publish” means

Publishing a TikTok post in Unified Social **sends a draft to the TikTok inbox**. You finish the
caption, cover and visibility in the TikTok app. The Publishing board shows these posts in the
Published column with the note **“Sent to TikTok inbox — finish in the TikTok app.”**

## TikTok Accounts API (comments and official insights)

Comments, comment replies and official business insights use the **TikTok Accounts API** on
[TikTok API for Business](https://business-api.tiktok.com/portal/docs/get-started/v1.3). This is a
**separate portal and a separate developer app** from Desktop Login Kit on developers.tiktok.com.

1. Create a TikTok for Business account, Become a Developer, and complete the Accounts API Access
   Application Form (required since 20 March 2026 before an app with the “TikTok Accounts” scope).
2. Create a new developer app, select the TikTok Accounts permissions (Account User, Get Account
   Media, Get Business Comment, Manage Account Comment), upload a logo, and register this redirect
   URL **exactly**, including the trailing slash:

   `https://social.example.com/v1/oauth/tiktok_business/callback/`

   TikTok requires https, a trailing slash, and no port. Do not use the 127.0.0.1 Login Kit address.

3. After approval, open **Setup → TikTok Accounts API**, paste the App ID and Secret, and Connect
   from `https://social.example.com` (not 127.0.0.1). Unified Social attaches the Business token to the
   existing TikTok account with the same @username and does not replace the Login Kit login used
   for inbox drafts.

Features turn on automatically once that app is connected. The old `tiktok.businessApi` config flag
is still read for compatibility but is no longer required.

Until then, Analytics still shows public totals from the Display API `video.list` (views and
engagements on recent public videos). Those are not ad impressions.

Official references:

- Desktop Login Kit: https://developers.tiktok.com/doc/login-kit-desktop
- Content Posting API: https://developers.tiktok.com/doc/content-posting-api-get-started
- Display API: https://developers.tiktok.com/doc/tiktok-api-v2-introduction
- Accounts API get started: https://business-api.tiktok.com/portal/docs/get-started/v1.3
- Accounts API authorization: https://business-api.tiktok.com/portal/docs/accounts-api-authorization/v1.3
- Accounts API authentication: https://business-api.tiktok.com/portal/docs/accounts-api-authentication/v1.3
