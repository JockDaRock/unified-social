# TikTok setup (Desktop Login Kit + inbox drafts or Direct Post)

Checked against official TikTok docs on **2026-11-15**. Unified Social uses _your_ TikTok
developer app. Tokens stay in the local vault on this computer.

## Redirect URI to register

Register this **exact** Redirect URI on the Login Kit (Desktop) product:

- `http://127.0.0.1:4777/oauth/tiktok/callback`

Desktop Login Kit requires `http://127.0.0.1` with an explicit port and PKCE. Do not use
`localhost` or a public HTTPS URL for this app.

## Steps in the TikTok developer portal

1. Open [TikTok Developer apps](https://developers.tiktok.com/apps) and create an app you own.
2. Add the **Login Kit** product.
   - Login platforms: **Desktop**.
   - Redirect URI: `http://127.0.0.1:4777/oauth/tiktok/callback`.
   - Request and justify these scopes:
     - `user.info.basic` — identify the user after login.
     - `user.info.profile` — show the @username in Unified Social.
     - `user.info.stats` — follower, likes and video counts (`user/info` `follower_count`,
       `likes_count`, `video_count`) for Analytics. Accounts connected before this scope was
       added keep syncing views; Analytics shows "Reconnect TikTok to grant user.info.stats"
       until you reconnect once.
     - `video.list` — list public videos and public metrics for Analytics.
     - `video.upload` — upload a video to the user's TikTok inbox as a draft.
3. Add the **Content Posting API** product. By default this build uses the **upload-to-inbox**
   path (`/v2/post/publish/inbox/video/init/` with `FILE_UPLOAD` and chunked PUT), which needs no
   audit. Direct Post is optional; see below.
4. Copy the **Client Key** and **Client Secret** into Setup → TikTok, then Connect.

## What “Publish” means

Each TikTok account has a **posting mode** (Setup → Accounts → the TikTok row → Posting):

- **Inbox drafts** (default): publishing **sends a draft to the TikTok inbox**. You finish the
  caption, cover and visibility in the TikTok app. The Publishing board shows these posts in the
  Published column with the neutral note **“Waiting in TikTok inbox”**, and the post editor shows
  the same note.
- **Direct Post**: publishing posts the video straight to the profile with the settings chosen in
  the editor. It needs the `video.publish` scope on the account's sign-in. Without it, the account
  row and the post editor show “TikTok sign-in is missing video.publish — click Reconnect”, approval
  is blocked, and publishing fails with that message. It never falls back to the inbox.

## Direct Post (optional)

Sources (checked 2026-12-15): [Get started](https://developers.tiktok.com/doc/content-posting-api-get-started),
[Query Creator Info](https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info),
[Post a Video Directly](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post),
[Get Post Status](https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status),
[Content Sharing Guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines).

1. In the developer portal, open the Content Posting API settings, turn on **Direct Post**, and add
   the `video.publish` scope. An app that is already live needs a new revision submitted for review.
2. In Setup → TikTok leave **Direct Post** at `(default)` or set it to `on`. Unified Social then
   asks for `video.publish` when you connect or reconnect. Set it to `off` only if the app doesn't
   have `video.publish` and TikTok shows a scope error. Reconnecting an account whose Posting mode
   is Direct Post asks for `video.publish` even when the app setting is `off`.
3. Reconnect the TikTok account, then set its Posting mode to **Direct Post**.

Until TikTok audits the app (Content Posting API audit), every direct post is visible to the creator
only (`SELF_ONLY`), at most 5 users can post in 24 hours, and the TikTok account must be **private**
when posting. Otherwise TikTok answers `unaudited_client_can_only_post_to_private_accounts`, which
Unified Social shows as a plain message.

How a direct post runs: Query Creator Info (every time the editor opens and again just before
posting), then `/v2/post/publish/video/init/` with `post_info` and `FILE_UPLOAD`, then the chunked
upload, then polling `/v2/post/publish/status/fetch/` until `PUBLISH_COMPLETE` or `FAILED`.
Unified Social stores the `publish_id` (audit log) and the public post id when TikTok returns one
(only after the post is public and has passed moderation; otherwise the `publish_id` is kept).

The editor follows the Content Sharing Guidelines:

- the creator's nickname and avatar;
- a privacy dropdown built from the creator's `privacy_level_options`, with **no default**;
- Comment, Duet and Stitch unchecked by default, greyed out when the creator has turned them off;
- commercial content disclosure (off by default): “Your brand” labels the video “Promotional
  content”, “Branded content” labels it “Paid partnership”; at least one must be chosen, and
  branded content can't be “Only me” (Branded content is disabled while privacy is “Only me”, and
  “Only me” is disabled while Branded content is checked);
- a duration check against `max_video_post_duration_sec`;
- the preview, the note that the post may take a few minutes to process, and the declaration
  “By posting, you agree to TikTok's Music Usage Confirmation” (or “Branded Content Policy and
  Music Usage Confirmation” for branded content) next to Approve;
- Approve stays blocked while a choice is missing or Query Creator Info says the creator can't post.

A person still approves every post. Agents use the same fields through the API and MCP:
`options.tiktok = { privacyLevel, allowComment, allowDuet, allowStitch, commercialContent,
yourBrand, brandedContent, isAigc }` on a variant, `GET /v1/accounts/{id}/tiktok/creator-info`
(MCP `get_tiktok_creator_info`), and `PATCH /v1/accounts/{id}/settings` `{ "tiktokPostMode":
"inbox" | "direct" }` (owner only).

Audit notes: the guidelines say a tool to upload content only to accounts you or your team manage
is not an acceptable use, and they prefer `PULL_FROM_URL` when the file is already on a server
(this build uses `FILE_UPLOAD`).

## TikTok Accounts API (comments and official insights)

Comments, comment replies and official business insights use the **TikTok Accounts API** on
[TikTok API for Business](https://business-api.tiktok.com/portal/docs/get-started/v1.3). This is a
**separate portal and a separate developer app** from Desktop Login Kit on developers.tiktok.com.

1. Create a TikTok for Business account, Become a Developer, and complete the Accounts API Access
   Application Form (required since 20 March 2026 before an app with the “TikTok Accounts” scope).
2. Create a new developer app, select the TikTok Accounts permissions (Account User, Get Account
   Media, Get Business Comment, Manage Account Comment), upload a logo, and register this redirect
   URL **exactly**, including the trailing slash:

   `https://social.example.com/oauth/tiktok_business/callback/`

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
- Content Sharing Guidelines: https://developers.tiktok.com/doc/content-sharing-guidelines
- Display API: https://developers.tiktok.com/doc/tiktok-api-v2-introduction
- Accounts API get started: https://business-api.tiktok.com/portal/docs/get-started/v1.3
- Accounts API authorization: https://business-api.tiktok.com/portal/docs/accounts-api-authorization/v1.3
- Accounts API authentication: https://business-api.tiktok.com/portal/docs/accounts-api-authentication/v1.3
