# Platform notes: verified facts, unverified assumptions and discrepancies

Checked against official docs on **2026-10-21** (America/Chicago). Code comments cite the same
URLs. Anything marked **UNVERIFIED** is an assumption: it is not confirmed by an official doc
page, and should be checked during the first real connection. No prices or limits in this repo are
invented. Where a number isn't published, the code doesn't assume one.

## Meta (Facebook Pages + Instagram via Facebook Login)

Graph API version: **v26.0** (`GRAPH_VERSION` in `packages/providers/src/meta/graph.js`).
Changelog: https://developers.facebook.com/docs/graph-api/changelog

### Verified

| Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Source                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| The OAuth dialog is `https://www.facebook.com/{ver}/dialog/oauth`. The code is exchanged at `GET /oauth/access_token`. Redirect URIs must match exactly.                                                                                                                                                                                                                                                                                                                                                                                                                        | https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow                                                      |
| Facebook Login for Business uses `config_id` configurations. A `scope` list is also accepted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | https://developers.facebook.com/docs/facebook-login/facebook-login-for-business                                                      |
| Short-lived user tokens are exchanged with `grant_type=fb_exchange_token`; the result lasts about 60 days. Page tokens from a long-lived user token "do not have an expiration date".                                                                                                                                                                                                                                                                                                                                                                                           | https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived                                              |
| `appsecret_proof` = HMAC-SHA256 of the access token, keyed with the app secret. It's sent on every call.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | https://developers.facebook.com/docs/graph-api/securing-requests                                                                     |
| Health check: `GET /debug_token` with an `{app-id}\|{app-secret}` app token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | https://developers.facebook.com/docs/graph-api/reference/debug_token                                                                 |
| Page posts: `POST /{page}/feed` with `message` and `link`. Native scheduling uses `published=false` + `scheduled_publish_time`, from 10 minutes to 30 days ahead. Scheduled posts are deleted with `DELETE /{post}`.                                                                                                                                                                                                                                                                                                                                                            | https://developers.facebook.com/docs/pages-api/posts                                                                                 |
| Page photos: `POST /{page}/photos` with `url` (or multipart `source`) and `caption`. Max 10 MB; JPEG/BMP/PNG/GIF/TIFF. Photos accept `scheduled_publish_time`. Multi-photo posts upload each photo with `published=false` (and `temporary=true` + `unpublished_content_type=SCHEDULED` when scheduled), then post to `/feed` with `attached_media[i]={"media_fbid":...}`.                                                                                                                                                                                                       | https://developers.facebook.com/docs/graph-api/reference/page/photos/                                                                |
| FB comments: `GET /{post}/comments`. Replying is `POST /{comment}/comments`. Error 1705 means you commented as a user rather than the Page.                                                                                                                                                                                                                                                                                                                                                                                                                                     | https://developers.facebook.com/docs/pages-api/comments-mentions                                                                     |
| The IG account is found through `GET /me/accounts?fields=...,instagram_business_account{...}`. `/me/accounts` returns the Page `tasks`.                                                                                                                                                                                                                                                                                                                                                                                                                                         | https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started                                |
| IG publishing uses the **Page access token**. Steps: create a container (`POST /{ig}/media`), then `POST /{ig}/media_publish`. Carousels take up to **20** items (`is_carousel_item`, `children`). Reels use `media_type=REELS`. Images must be **JPEG** and on a **public** server; Meta fetches them. `alt_text` is supported on image posts. Poll container `status_code` about once a minute, for at most 5 minutes. Resumable video upload goes to `https://rupload.facebook.com/ig-api-upload/{ver}/{container}` (headers `Authorization: OAuth`, `offset`, `file_size`). | https://developers.facebook.com/docs/instagram-platform/content-publishing                                                           |
| IG publishing limit: check `GET /{ig}/content_publishing_limit?fields=quota_usage,config` before publishing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit               |
| IG comments: `GET /{media}/comments`. Reply with `POST /{comment}/replies {message}`. Uses the Page token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | https://developers.facebook.com/docs/instagram-platform/comment-moderation                                                           |
| IG and Page insights endpoints and metric names used: `reach` (time series), plus total-value metrics; and Page metrics `page_media_view`, `page_total_media_view_unique`, `page_post_engagements`, `page_follows`.                                                                                                                                                                                                                                                                                                                                                             | https://developers.facebook.com/docs/instagram-platform/insights , https://developers.facebook.com/docs/graph-api/reference/insights |
| Error codes and handling (190 invalid token, 4/17/32/613 rate limits, 10/200 permissions, 100 invalid parameter).                                                                                                                                                                                                                                                                                                                                                                                                                                                               | https://developers.facebook.com/docs/graph-api/guides/error-handling                                                                 |
| Development mode + Standard Access is enough for accounts whose owners have a role on the app. App Review / Advanced Access applies to other people's accounts and to Live mode. The IG content-publishing page says **Page Publishing Authorization (PPA)** may be required.                                                                                                                                                                                                                                                                                                   | content-publishing + get-started pages above                                                                                         |

### UNVERIFIED / assumptions

- **Local redirect URI.** I couldn't confirm from a docs page whether Meta accepts
  `http://localhost:4777/oauth/meta/callback` (the default) or `http://127.0.0.1:...` for your
  app. Meta's dashboard has said that localhost redirects are allowed automatically in Development
  mode. If neither works, use the **Paste a token** fallback (Graph API Explorer).
- **App-creation UI labels** ("Business" app type, use-case names, "Configurations"). Meta changes
  these often.
- **IG comment fields.** Requesting `username` on comments and expanding `replies{...}` follows
  the reference pattern but wasn't confirmed field by field. If a field is rejected, the sync
  logs an error on the account and the inbox stays as it was.
- **Native FB schedule confirmation.** After a natively scheduled FB post's time, a
  `confirm_remote` job runs 5 minutes later. It marks the post published, but it doesn't yet
  re-read the post to prove it went out.
- **Visibility of Development-mode posts.** It's unverified whether the public can see Page posts
  made by a Development-mode app. If they can't, the app needs Live mode and App Review.
- **Metric availability.** Meta retires Page and IG metrics often. Unknown metrics (error 100) are
  retried one by one and skipped, so analytics may show fewer rows than requested.

### Discrepancies found in Meta's docs

- **`pages_read_user_engagement`.** The Pages posts page lists it as required, but it isn't in the
  Facebook Login for Business permission list, and it isn't a permission I could confirm exists.
  It is **not** requested. If publishing fails with a permission error, add it in your login
  configuration and reconnect.
- **IG daily limit: 100 vs 50.** The content-publishing page says 100 API-published posts per
  rolling 24 hours in one section, and 50 in the carousel section. The code doesn't hard-code
  either. It asks `content_publishing_limit` for the live `quota_usage` and `config.quota_total`,
  and refuses to publish when the quota is used up.

### Posts in the Unified Inbox (checked 2026-10-23)

Verified:

- **Facebook Page feed.** `GET /{page-id}/feed` returns posts by the Page, posts by visitors, and
  public posts the Page is tagged in. It needs a Page token with `pages_read_engagement` and
  `pages_read_user_content` (both already requested). It can also return unpublished posts, so the
  sync skips `is_published=false`. `from` is the creator. Max `limit` is 100.
  https://developers.facebook.com/docs/graph-api/reference/v26.0/page/feed/
- **Tagged posts.** `GET /{page-id}/tagged` needs `pages_read_user_content` and `pages_show_list`
  (both already requested). For posts by people, `from` "is returned only if the user making the
  request is the same user who created the post", so a missing `from` is treated as "someone
  else". These are stored as `mention` items.
  https://developers.facebook.com/docs/graph-api/reference/page/tagged/
- **Comment counts.** The comments edge returns `summary.total_count` when `summary` is requested.
  The sync asks for it inline with field expansion: `comments.limit(0).summary(true)`.
  https://developers.facebook.com/docs/graph-api/reference/object/comments/ ,
  https://developers.facebook.com/docs/graph-api/guides/field-expansion
- **Replying to a visitor or tagged post** is a comment on it: `POST /{post-id}/comments`, the
  same edge as replying to a comment (`pages_manage_engagement`, already requested).
  https://developers.facebook.com/docs/pages-api/comments-mentions
- **IG media fields** `media_url`, `thumbnail_url`, `comments_count`, `like_count`, `permalink`.
  `media_url` can be missing (for example copyrighted audio), so the inbox falls back to
  `thumbnail_url` and then to a platform tile.
  https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/ (updated
  Oct 20, 2026)
- **No new permission was needed.** Every edge above is covered by the scopes the Meta wizard
  already requests (`META_SCOPES` in `packages/providers/src/meta/guide.js`).

Assumptions and choices:

- **`/{page-id}/visitor_posts` is not used.** Its reference page contradicts itself: one part
  says it is not supported for Pages on the New Pages Experience, another lists it as supported.
  The feed already includes visitor posts, so the sync uses `feed` and `tagged` only.
  https://developers.facebook.com/docs/graph-api/reference/page/visitor_posts/
- **"Own" detection.** FB: `from.id` equals the Page id. IG: the comment `username` equals the
  account's handle (case-insensitive). X: posts from `GET /2/users/{id}/tweets`. Own posts, own
  comments and own replies are stored as `is_own=1`, status `done`, and never count as "needs
  reply".
- **"Needs reply"** = not own, status `open`, no reply sent from Unified Social, and no own reply
  synced under it. On Instagram a reply to a reply is filed under the top-level comment (the API
  has no deeper nesting), so answering anyone in that sub-thread marks the top comment answered.
- **X posts in the inbox.** The hourly X inbox sync reads `GET /2/users/{id}/tweets` with its own
  `since_id` (`tweetsSinceId`), next to the mentions read. The first sync reads your last 10 posts
  (10 × $0.005 = $0.05, or $0.01 with Owned Reads). After that only new posts are billed, and an
  hour with nothing new returns no posts (X bills per post returned). The metrics sync reads
  the same timeline and refreshes the reply and like counts (billed at most once per account per UTC
  day, even with two analytics runs a day; see DEVELOPMENT.md, Analytics sync times). Before 2026-10-23 the inbox sync read
  only mentions, so X posts appeared only after the daily metrics run. Mentions thread under a post
  when their `conversation_id` is one of your posts.

### Facebook Page video posts (checked 2026-12-15)

One video per Facebook post, with the post text as its description. A video can't be mixed with photos
and can't carry a link (put the link in the text). Same permissions as other Page posts:
`pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, with a Page token from someone who can
perform the `CREATE_CONTENT` task. No new scope or app review item.

| Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Source                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `POST /{page-id}/videos` creates and publishes a video; parameters `file_url` (accessible URL, can't be combined with `upload_phase`), `source` (multipart file), `description`, `title`, `published`, `scheduled_publish_time` and the chunked `upload_phase` (start, transfer, finish) with `upload_session_id`, `start_offset`, `end_offset`, `video_file_chunk`, `file_size`. Requires `pages_manage_posts`, `pages_read_engagement`, `pages_show_list` and the CREATE_CONTENT task. | https://developers.facebook.com/docs/graph-api/reference/page/videos/  |
| `scheduled_publish_time` on videos: "between 10 mins and 6 months from the time of publishing the video"; `published` defaults to true. Unified Social uses 10 minutes to 30 days, like other native Facebook schedules.                                                                                                                                                                                                                                                                 | same page                                                              |
| Success returns the video `id`, not a feed post id. Error codes listed: 389 (unable to fetch the video from the URL), 382 (file too small), 6000/6001 (upload problem), 100, 190, 200.                                                                                                                                                                                                                                                                                                   | same page                                                              |
| All Video API requests go to `graph.facebook.com`; `graph-video.facebook.com` is deprecated.                                                                                                                                                                                                                                                                                                                                                                                             | https://developers.facebook.com/docs/video-api/overview                |
| The current publishing guide uses the Resumable Upload API (`/{app-id}/uploads`, needs a user access token) and `fbuploader_video_file_chunk`. Unified Social doesn't use it; it uses the chunked `upload_phase` flow listed on the Page videos reference with the Page token.                                                                                                                                                                                                           | https://developers.facebook.com/docs/video-api/guides/publishing       |
| `GET /{video-id}?fields=status` returns `uploading_phase`, `processing_phase`, `publishing_phase` and `video_status` (error, expired, processing, ready, uploading, upload_failed, upload_complete).                                                                                                                                                                                                                                                                                     | https://developers.facebook.com/docs/video-api/guides/reels-publishing |

How Unified Social publishes:

- A video with a public URL, or an uploaded video when the installation is publicly hosted (public media
  link, docs/MEDIA.md), goes by `file_url`. Unified Social then reads the video status a few times and
  fails the post with Meta's message if the upload or processing reports an error. If Meta rejects the
  URL and the file is local, the file is uploaded in chunks instead.
- An uploaded video on an installation that isn't publicly hosted is uploaded in chunks (constant
  memory, the byte ranges Meta asks for).
- **Native scheduling** (`published=false` + `scheduled_publish_time`) is used only for the `file_url`
  path. A local file that needs the chunked upload is published by the local runner at the scheduled time.
- The stored id is the video id. Cancelling a natively scheduled video calls `DELETE /{video-id}`.

UNVERIFIED (not on Meta's pages): the maximum file size and length of a Facebook feed video (Unified
Social doesn't enforce one; Meta rejects too-large files and the error is shown); that
`permalink_url` on the video node is readable with a Page token (read best-effort, falling back to
`https://www.facebook.com/{video-id}`); that per-post insights accept `{page-id}_{video-id}` as the post id
(the metrics sync notes a failure per post and never stops the others); that `DELETE /{video-id}`
cancels a scheduled video; whether chunked-upload `finish` accepts `published=false` +
`scheduled_publish_time` (not used); that Meta's `file_url` fetch is allowed by the `/m/` links (the
Reels guide says hosts that restrict access via robots.txt are rejected and the
`facebookexternalhit/1.1` user agent must be allowed; the `/m/` route sends only `X-Robots-Tag: noindex`).

### Not supported in v1 (by design)

- Facebook stories, Reels and more than one video (or a video mixed with photos or a link) in a Facebook post.
- Instagram stories.
- Instagram product tags and collaborators.
- Uploading images for Instagram from your disk when Unified Social is not publicly hosted. Meta
  must fetch images from a public URL; with internet mode on, uploads are shared through temporary
  public media links (docs/MEDIA.md). Reels can be uploaded from disk through resumable upload.

## Instagram via Instagram Login (checked 2026-10-23)

Connector `instagram_login` (`packages/providers/src/instagram-login/`). Accounts use platform
`instagram` and the same adapter as Facebook Login; only the host, the token and the login differ.

### Verified

- **Login (Business Login for Instagram).** The browser goes to
  `https://www.instagram.com/oauth/authorize` with `client_id`, `redirect_uri`,
  `response_type=code`, comma-separated `scope` and `state` (`force_reauth=true` is optional). The
  code comes back with `#_` appended, which must be removed; it is valid for 1 hour and works once.
  The code is exchanged with `POST https://api.instagram.com/oauth/access_token` (form fields
  `client_id`, `client_secret`, `grant_type=authorization_code`, `redirect_uri`, `code`). The
  response is `{ data: [{ access_token, user_id, permissions }] }`.
  https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login/
- **Long-lived token.** `GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=…&access_token=<short>`
  returns `{ access_token, token_type, expires_in }`; valid for 60 days. Same page as above.
- **Refresh.** `GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=…`.
  The token must be at least 24 hours old and not expired; unrefreshed tokens expire after 60
  days. https://developers.facebook.com/docs/instagram-platform/reference/refresh_access_token/
- **Scopes.** `instagram_business_basic`, `instagram_business_content_publish`,
  `instagram_business_manage_comments`, `instagram_business_manage_insights`. App creation:
  use case Other, type Business, add Instagram; the account must be public and professional.
  https://developers.facebook.com/docs/instagram-platform/create-an-instagram-app/
- **One Instagram setup per app**, so this connector needs its own Meta app.
  https://developers.facebook.com/docs/development/create-an-app/instagram-use-case
- **Profile.** `GET https://graph.instagram.com/v26.0/me?fields=user_id,username,…`. `user_id` is
  the professional account id (the one used in API paths and webhooks); `id` is app-scoped. The
  doc's example response is wrapped in `data: [...]`; the code accepts both shapes.
  https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/get-started/
- **Host.** Content publishing (`/<IG_ID>/media`, `/media_publish`, container `status_code`,
  `/content_publishing_limit`), comment moderation and insights all use `graph.instagram.com` with
  the Instagram User token for Instagram Login.
  https://developers.facebook.com/docs/instagram-platform/content-publishing/ ,
  https://developers.facebook.com/docs/instagram-platform/comment-moderation ,
  https://developers.facebook.com/docs/instagram-platform/insights (all updated 2026-10-20)
- **Resumable (local file) video upload** is "Only for apps that have implemented Facebook Login
  for Business". Instagram Login accounts must use a public video URL; the app refuses a local
  video before calling Meta. Content-publishing page above.
- **Personal accounts** cannot use the API; switching to a free Creator account:
  https://help.instagram.com/502981923235522/

### UNVERIFIED / assumptions

- **https redirect required.** Meta's docs don't state it plainly; developer reports say the
  Business login settings reject `http://` redirect URLs. The app therefore registers
  `https://localhost:<port+1>/oauth/instagram_login/callback`, served by a local https listener
  with a self-signed certificate (`packages/server/src/local-tls.js`), with a "paste the redirected
  URL" fallback. Whether Meta accepts `localhost` here is also unconfirmed.
- **`appsecret_proof` on graph.instagram.com.** Not documented for Instagram Login, so it is not
  sent.
- **Same id across logins.** Not documented whether Facebook Login's `instagram_business_account`
  id equals Instagram Login's `user_id`. The duplicate check uses the id and falls back to the
  username (case-insensitive).
- **`account_type` values.** The code treats `PERSONAL` as unsupported (greyed out in the picker);
  the `/me` field list for Instagram Login doesn't enumerate the values.
- **Error shape.** Login errors are read as `{ error_type, code, error_message }` and Graph errors
  as `{ error: { … } }`; both are handled.
- **Insights metrics.** The same metric names as Facebook Login are requested; unknown metrics are
  skipped as before.

### Discrepancies found in Meta's docs

- **Authorize host.** The Business Login guide uses `https://www.instagram.com/oauth/authorize`;
  some reference pages show `https://api.instagram.com/oauth/authorize`. The code uses
  `www.instagram.com`.
- **Token response shape.** The guide shows `{ data: [ … ] }`; older examples show a flat object.
  Both are accepted.
- **Publishing limit 100 vs 50**, as for Facebook Login: the live `content_publishing_limit` is
  used.

## X (API v2, pay-per-use)

### Verified

| Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Source                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Developer apps are created in the X Developer Console (https://console.x.com). OAuth 2.0 Client ID/Secret are shown once.                                                                                                                                                                                                                                                                                                                                                                | https://docs.x.com/fundamentals/developer-apps                                                               |
| OAuth 2.0 Authorization Code + PKCE: authorize at `https://x.com/i/oauth2/authorize`, token at `POST https://api.x.com/2/oauth2/token`. Confidential clients use HTTP Basic `client_id:client_secret`. Revoke at `/2/oauth2/revoke`. The redirect must match the allowlist; for local development, "use http://127.0.0.1 (not localhost)".                                                                                                                                               | https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token                                   |
| Access tokens last **2 hours** unless `offline.access` is used, which issues a refresh token. The auth code expires after **30 seconds**.                                                                                                                                                                                                                                                                                                                                                | https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code                                  |
| Create post: `POST /2/tweets` with `text`, `reply.in_reply_to_tweet_id`, `media.media_ids` (max **4**).                                                                                                                                                                                                                                                                                                                                                                                  | https://docs.x.com/x-api/posts/create-post                                                                   |
| Media: chunked upload `POST /2/media/upload/initialize` (JSON `media_type`, `total_bytes`, `media_category`), then `/{id}/append` (multipart, segments of 5 MB or less), then `/{id}/finalize`. Status: `GET /2/media/upload?command=STATUS&media_id=` with states `pending`, `in_progress`, `succeeded` or `failed`, plus `check_after_secs`.                                                                                                                                           | https://docs.x.com/x-api/media/quickstart/media-upload-chunked , https://docs.x.com/x-api/media/upload-media |
| Own timeline `GET /2/users/{id}/tweets`, mentions `GET /2/users/{id}/mentions` (`since_id`, `tweet.fields`, `expansions`).                                                                                                                                                                                                                                                                                                                                                               | https://docs.x.com/x-api/users/get-posts , https://docs.x.com/x-api/users/get-mentions                       |
| HTTP 429 responses carry `x-rate-limit-reset`; the client waits until then.                                                                                                                                                                                                                                                                                                                                                                                                              | https://docs.x.com/x-api/fundamentals/rate-limits                                                            |
| **Pricing (pay-per-use), used by the cost counter (`packages/providers/src/x/pricing.js`):** Post create **$0.015**, or **$0.200** when the post contains a URL. Posts read **$0.005** per post returned. User read **$0.010** per user. "Owned reads" cost **$0.001** per resource for `/users/{id}/tweets` and `/mentions` when the user owns the app. Charges for the same resource are deduplicated within a 24-hour UTC window. Pay-per-use reads are capped at 3M posts per month. | https://docs.x.com/x-api/getting-started/pricing                                                             |

Media size limits (checked 2026-10-29, https://docs.x.com/x-api/media/quickstart/media-upload-chunked):
`tweet_image` 5 MB, `tweet_gif` 15 MB, `tweet_video` 512 MB. They are checked when the file size is
known (uploads). See [`MEDIA.md`](MEDIA.md).

### Cost counter and cap

- Before each billable call, the client estimates its cost and checks the account's
  month-to-date estimate (calendar month, UTC) against the **monthly cap** (Settings, or
  Setup → X; default **$5.00**; `0` blocks every call). A call that would exceed the cap is
  refused with `402 spend_cap` and logged as `blocked:<operation>` in the usage ledger.
- After the call, the actual estimate is recorded. Read calls are priced on the number of posts
  and users returned.
- The estimate is conservative. Reads use the regular Posts read price unless you set "I own this
  X developer app" to yes in Setup → X (Owned Reads pricing). Users returned through `expansions` are counted at the User read price.
  24-hour deduplication is **not** modelled, so the estimate can be higher than your bill, but not
  lower.
- Health checks make **no** billed call: the client only checks token expiry and refreshes the
  token if needed.

### UNVERIFIED / assumptions

- **Media upload price.** It isn't listed on the pricing page, so it's counted as $0 and shown as
  "unpriced".
- **Expansions billing.** It's unverified whether users returned through `expansions` are billed
  as User reads. The counter assumes they are (conservative).
- **"Summoned" pricing.** The pricing page lists a lower post-create price for "summoned"
  replies. It isn't applied, because the exact condition is unclear.
- **Developer Console screen names** ("User authentication settings", app type names) may differ
  from the guide text.
- **Refresh token rotation.** If X doesn't return a new refresh token on refresh, the old one is
  kept. The docs don't state rotation behaviour explicitly.

## LinkedIn: personal profile and Pages (checked 2026-10-23)

Two connectors, each on its own LinkedIn developer app:

- **`linkedin` (personal profile).** Self-serve products "Share on LinkedIn" (`w_member_social`)
  and "Sign In with LinkedIn using OpenID Connect" (`openid profile`). Publishing only.
- **`linkedin_cma` (Pages, optional).** The Community Management API, granted after LinkedIn's
  review, on a separate app with no other products. Pages publish, inbox (comments, replies and
  mentions), reply as the Page (owner approval), analytics and daily snapshots; the personal
  profile can come along in the same sign-in and gets profile analytics.

The app requests only the scopes the CMA app has (ticked in Setup). A feature whose scope is
missing shows "needs Community Management API approval" (account limitations, analytics
`skipped`, inbox `skipped`) instead of failing. The Bright Data LinkedIn option is unchanged.

### Verified

| Fact                                                                                                                                                                                                                                                                                                                                                                                | Used for                                                                                                | Source                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Share on LinkedIn grants `w_member_social` (Products tab, self-serve); its own documented limits are 150 requests/member/day and 100,000/app/day (UTC).                                                                                                                                                                                                                             | Personal app setup                                                                                      | https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin                                                                                                            |
| Sign In with LinkedIn using OpenID Connect: scopes `openid profile email`, `/v2/userinfo` returns `sub`, `name`, `picture`.                                                                                                                                                                                                                                                         | Personal profile identity                                                                               | https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2                                                                                                     |
| Authorization Code Flow: `https://www.linkedin.com/oauth/v2/authorization` and `/oauth/v2/accessToken`; the code is valid 30 minutes; access tokens last 60 days.                                                                                                                                                                                                                   | OAuth, paste fallback                                                                                   | https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow                                                                                                                 |
| Programmatic refresh tokens exist only for approved MDP partners: 60-day access token, 365-day refresh token, `grant_type=refresh_token`; LinkedIn may revoke them anytime, then the member must sign in again.                                                                                                                                                                     | Auto refresh only when a refresh token was granted; otherwise "Needs reconnect" 7 days before expiry    | https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens                                                                                                             |
| Community Management API permissions: `r_basicprofile`, `r_organization_followers`, `r_organization_social`, `r_organization_social_feed`, `rw_organization_admin`, `w_member_social`, `w_member_social_feed`, `w_organization_social`, `w_organization_social_feed`, `r_member_postAnalytics`, `r_member_profileAnalytics`, `r_1st_connections_size`.                              | Scope picker options                                                                                    | https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access                                                                                                                                   |
| Development tier: 500 calls/app and 100 calls/member per 24 h, no BATCH_GET, social-action webhooks disabled, integration to be finished within 12 months; Standard tier has no restrictions.                                                                                                                                                                                       | Local daily budget (90/member, 450/app, `config.linkedin`), no batch calls, polling instead of webhooks | https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access                                                                                                                                   |
| The CMA must be requested on a new app with no other products; `r_member_social` (reading a member's own posts) is closed.                                                                                                                                                                                                                                                          | Two separate apps; no inbox for profiles                                                                | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview                                                                                                  |
| Standard tier review asks for a screen recording, test credentials and a product overview.                                                                                                                                                                                                                                                                                          | Setup guide "Later: Standard tier"                                                                      | https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review                                                                                                                     |
| Rate limits are per member and per app per UTC day; a 429 means the limit was hit; the Developer Portal Analytics tab shows usage.                                                                                                                                                                                                                                                  | Rate-limit errors, budget reset at 00:00 UTC                                                            | https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits                                                                                                                         |
| Versioned `/rest` APIs need `Linkedin-Version: YYYYMM` and `X-Restli-Protocol-Version: 2.0.0`; versions are supported at least a year (202511 sunsets 2026-11-16). Default here: `202610`, overridable in Setup.                                                                                                                                                                    | Every REST call                                                                                         | https://learn.microsoft.com/en-us/linkedin/marketing/versioning, https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/protocol-version                                                   |
| Posts API: `POST /rest/posts` with `author`, `commentary`, `visibility PUBLIC`, `distribution.feedDistribution MAIN_FEED`, `lifecycleState PUBLISHED`; the id comes back in `x-restli-id`; article, single image (`content.media`) and multi-image (`content.multiImage`) content; `w_member_social` covers member posts and `w_organization_social` Page posts; FINDER `q=author`. | Publish, list Page posts                                                                                | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api                                                                                                               |
| Little Text Format: reserved characters must be escaped; hashtags are `{hashtag                                                                                                                                                                                                                                                                                                     | \#                                                                                                      | tag}`.                                                                                                                                                                                                   | `commentary` encoding | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format |
| Images API: `initializeUpload`, then PUT the bytes to `uploadUrl`; JPG, PNG and GIF.                                                                                                                                                                                                                                                                                                | Image upload                                                                                            | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api                                                                                                              |
| Videos API: `initializeUpload {owner, fileSizeBytes, uploadCaptions, uploadThumbnail}` returns parts with `uploadUrl/firstByte/lastByte`; upload each part, keep its ETag, `finalizeUpload` with the ETags in order; status `WAITING_UPLOAD`, `PROCESSING`, `AVAILABLE`, `PROCESSING_FAILED`; MP4.                                                                                  | Video upload                                                                                            | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api                                                                                                              |
| Comments API: `GET/POST /rest/socialActions/{urn}/comments`; a nested reply posts to the parent comment's URN with `object` = the post URN and `parentComment` = the comment URN.                                                                                                                                                                                                   | Inbox, reply as the Page                                                                                | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/comments-api                                                                                                            |
| Organization social action notifications: `q=criteria`, `organizationalEntity`, `actions` (COMMENT, SHARE_MENTION, ...), optional `timeRange`; kept 60 days; webhooks recommended.                                                                                                                                                                                                  | Mentions and new comments in 1 call per sync                                                            | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-social-action-notifications                                                                         |
| Organization access control: `GET /rest/organizationAcls?q=roleAssignee` lists Pages where the member has a role (`ADMINISTRATOR`, `APPROVED`).                                                                                                                                                                                                                                     | Page discovery in the picker                                                                            | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role                                                                              |
| Share statistics: `organizationalEntityShareStatistics` with `timeIntervals` (DAY) and `shares=List(...)`/`ugcPosts=List(...)`; `totalShareStatistics` has impression, unique impression, click, like, comment, share counts and an engagement rate.                                                                                                                                | Page analytics, per-post snapshots                                                                      | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics                                                                                                 |
| Follower statistics and `networkSizes` (follower count).                                                                                                                                                                                                                                                                                                                            | Page follower gains and total                                                                           | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/follower-statistics                                                                                              |
| Member post analytics `memberCreatorPostAnalytics?q=me` (IMPRESSION, REACTION, COMMENT, RESHARE; DAILY) and `memberFollowersCount?q=me` need `r_member_postAnalytics` / `r_member_profileAnalytics`.                                                                                                                                                                                | Profile analytics (CMA only)                                                                            | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics, https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/follower-statistics |
| MultiImage posts take 2 to 20 images; the Videos API allows up to 5 GB per file.                                                                                                                                                                                                                                                                                                    | Validation                                                                                              | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api, https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api        |

### UNVERIFIED / assumptions

- **`/rest/posts` from a self-serve app.** The Share on LinkedIn page still documents the older
  `/v2/ugcPosts`; the Posts API page lists `w_member_social` but sits under Community
  Management. This build posts to `/rest/posts` (and `/rest/images`, `/rest/videos`) for the
  personal profile too. Widely used, but not stated for self-serve apps on LinkedIn's pages. If
  LinkedIn refuses it, the error shows on the post's publication and nothing is retried twice.
- **Person IDs per app.** Unclear whether OIDC `sub` (personal app) and `/v2/me` `id` (CMA app)
  are the same `urn:li:person` for one member. If they differ, connecting the profile through
  both apps can create two profile rows; disconnect one.
- **Shared token without `r_basicprofile`.** Pages from one CMA sign-in share a token, matched by
  the member URN. Without `r_basicprofile` the URN is unknown, so reconnecting one Page does not
  update its siblings: reconnect each.
- **3,000-character limit** for posts and the **210-character "…see more" fold** in the preview
  are commonly cited, not on an official page. Shown as ≈.
- **Video length and organic size.** The Videos page also quotes ad specs (3 s to 30 min, 75 KB to
  500 MB). Only the 5 GB API cap is checked here; LinkedIn may reject a large or long organic
  video while processing, which shows as `PROCESSING_FAILED`.
- **Redirect URLs over http.** LinkedIn's docs ask for https; the official sample app uses
  `http://localhost:8080`, so http localhost is used, with 127.0.0.1 and paste-the-URL fallbacks.
- **Commenter names.** Without member lookups (`r_basicprofile` of other members is not
  available), commenters show as "LinkedIn member".
- **Revocation.** No token revocation call is documented; Disconnect deletes the local token.
  Members can remove the app at linkedin.com > Settings > Data privacy > Permitted services.
- **No native scheduling.** LinkedIn's Posts API has no scheduled-publish field for this use, so
  posts are scheduled by the local job runner (the app must be running at publish time).

LinkedIn media limits (li-lms-2026-09, checked 2026-10-29): Images API: JPG, GIF and PNG, under
36,152,320 pixels
(https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api).
Videos API: MP4, 75 KB to 500 MB
(https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api).
See [`MEDIA.md`](MEDIA.md).

## Trends and Influencers collectors (checked 2026-10-23)

Code: `packages/providers/src/meta/discover.js`, `packages/providers/src/x/discover.js`,
`packages/server/src/services/discover.js`. Snapshot history lives in `trend_snapshots`
(migration `007_trends_influencers.sql`); the `refresh_trends` job refreshes due topics.

### Verified

| Fact                                                                                                                                                                                                                                                                                                        | Source                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Instagram Hashtag Search (`GET /ig_hashtag_search?user_id=&q=`, then `/{hashtag-id}/top_media` or `/recent_media`) is available for the Instagram API **with Facebook Login**. It needs `instagram_basic` and the **Instagram Public Content Access** feature.                                              | https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/hashtag-search     |
| Max **30 unique hashtags per Instagram user per 7 days**. `username` can't be requested on hashtag media, so hashtag posts have no author.                                                                                                                                                                  | same page                                                                                                    |
| Instagram Public Content Access is a feature that goes through App Review and needs business verification.                                                                                                                                                                                                  | https://developers.facebook.com/docs/features-reference/instagram-public-content-access                      |
| Business Discovery (`GET /{ig-user-id}?fields=business_discovery.username(name){...}`) reads public fields of other Business/Creator accounts (not age-gated ones). It needs `instagram_basic`, `instagram_manage_insights` and `pages_read_engagement`, which are already requested by the Meta connector. | https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery |
| Both Instagram endpoints are free; Graph API platform rate limits apply.                                                                                                                                                                                                                                    | https://developers.facebook.com/docs/graph-api/overview/rate-limiting                                        |
| X Recent search `GET /2/tweets/search/recent`: last 7 days, `max_results` 10..100, `sort_order` recency or relevancy, query up to 512 characters (self-serve).                                                                                                                                              | https://docs.x.com/x-api/posts/search-recent-posts                                                           |
| X Recent counts `GET /2/tweets/counts/recent`: last 7 days, `granularity` minute, hour or day.                                                                                                                                                                                                              | https://docs.x.com/x-api/posts/get-count-of-recent-posts                                                     |
| X user lookup `GET /2/users/by/username/{username}`.                                                                                                                                                                                                                                                        | https://docs.x.com/x-api/users/get-user-by-username                                                          |
| Rate limits per 15 minutes: recent search 450 per app / 300 per user; counts 300 per app; user lookup 300 per app / 900 per user.                                                                                                                                                                           | https://docs.x.com/x-api/fundamentals/rate-limits                                                            |
| Pay-per-use prices: Posts read **$0.005** per post, User read **$0.010** per user, Counts: Recent **$0.005** per request, Trends **$0.010** per request.                                                                                                                                                    | https://docs.x.com/x-api/getting-started/pricing                                                             |
| X trends by location (`GET /2/trends/by/woeid/{woeid}`) and personalized trends exist. They are **not built** yet.                                                                                                                                                                                          | https://docs.x.com/x-api/trends/get-trends-by-woeid                                                          |

### How the collectors spend money

- **Instagram hashtags:** free and on by default for every topic. A local ledger
  (`ig_hashtag_usage`) tracks the 30-per-7-days budget, so a new hashtag is refused before
  Instagram is called. Hashtag ids are cached, so re-reading a hashtag doesn't count twice.
- **X search:** billed, so it's **off by default**. Only the owner can turn it on, per topic, after
  a confirm dialog that shows the estimate. The worst case per term per refresh is 1 counts
  request + 10 posts + 10 authors = **$0.155**. Topics with X on refresh at most every 24 hours,
  and every call goes through the monthly spend cap and the usage ledger.
- **X creator lookup** (tracking an X account): ≈ **$0.06** (1 user + 5 posts).
- **Bright Data (TikTok, Reddit, LinkedIn, Facebook):** opt-in and billed per record. See
  [Bright Data](#bright-data-checked-2026-10-23) below.
- **TikTok, LinkedIn and Facebook native APIs:** no influencer discovery. None of them offers
  public creator search to a self-serve app. With Bright Data turned on, TikTok creators can be
  searched by keyword and TikTok, LinkedIn and Facebook (Pages) creators can be tracked by link.

### UNVERIFIED / assumptions

- **Token type for hashtag search.** The hashtag docs show a Facebook _User_ access token. The
  Meta connector stores a Page token for each Instagram account. Graph usually accepts it for IG
  user edges, but this hasn't been tried live. If Instagram refuses, the error is shown on the
  Trends page.
- **Expansions billing on search.** It's unverified whether X bills `includes.users` (authors)
  separately. The estimate assumes it does, so the real bill can be lower.
- **Momentum.** This is our own number: the change in volume versus the stored snapshot one
  window ago (for X, from daily counts). It's not a platform metric.
- **Instagram "volume".** This is likes + comments on a hashtag's top media, not a post count.
  Instagram doesn't publish hashtag post counts through this API.

## Bright Data (checked 2026-10-23)

Code: `packages/providers/src/brightdata/index.js` (client and normalizers),
`packages/server/src/services/brightdata.js` (settings, runs, polling, spend),
`packages/server/src/services/discover.js` (`ingestBrightData`). Runs are stored in
`brightdata_runs` (migration `008_brightdata.sql`).

Bright Data is a paid third-party source of **public** web data. It is **off by default**. The
owner turns it on in Settings → Bright Data with their own API key, then turns on each platform
separately, then turns it on per topic or creator. No logins, cookies or session data are ever
sent for any platform.

### Products and endpoints used

All four use the **Web Scraper API** (pre-built "scrapers" / datasets), asynchronous:
`POST /datasets/v3/trigger` starts a collection and returns a `snapshot_id`; the background job
runner polls `GET /datasets/v3/progress/{id}` and then downloads
`GET /datasets/v3/snapshot/{id}?format=json`. No request ever waits on a collection.

| Platform | Scraper (dataset ID)                                            | How it's called                                                                     | Used for                                  |
| -------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------- |
| TikTok   | TikTok – Posts (`gd_lu702nij2f790tmv9h`)                        | `type=discover_new&discover_by=keyword`, input `{search_keyword, num_of_posts}`     | Trend posts per term; creator search      |
| TikTok   | same                                                            | `discover_by=profile_url`, input `{url, num_of_posts}`                              | Tracking a creator                        |
| Reddit   | Reddit – Posts (`gd_lvz8ah06191smkebj4`)                        | `discover_by=keyword`, input `{keyword, date: "Past week", num_of_posts}`           | Trend posts per term                      |
| LinkedIn | LinkedIn – Posts (`gd_lyy3tktm25m4avu764`)                      | `discover_by=profile_url`, input `{url}` + `limit_per_input`                        | Tracking a public profile's posts         |
| Facebook | Facebook – Pages Posts by Profile URL (`gd_lkaxegm826bjpoo9m5`) | collect by URL (no `type`), input `{url, num_of_posts, include_profile_data: true}` | Tracking a public Facebook Page's posts   |
| (test)   | —                                                               | `GET /datasets/v3/snapshots?dataset_id=…&limit=1`                                   | Test connection (lists snapshots, no run) |

Dataset IDs are **not hard-wired**: the defaults above come from Bright Data's published scraper
catalog and can be changed in Settings → Bright Data → Dataset IDs. Facebook `page_email` /
`page_phone` fields are dropped and never stored.

### Verified

| Fact                                                                                                                                                                                                                                 | Source                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth is `Authorization: Bearer <API key>`; API keys are created under Account settings → Users and API keys.                                                                                                                         | https://docs.brightdata.com/api-reference/authentication , https://brightdata.com/cp/setting/users                                                               |
| Trigger: `POST https://api.brightdata.com/datasets/v3/trigger?dataset_id=…` with `include_errors`, `type=discover_new`, `discover_by=…`, `limit_per_input`; body `input: [...]`; returns `snapshot_id` at once (no `deadline` sent). | https://docs.brightdata.com/api-reference/rest-api/scraper/asynchronous-requests , https://docs.brightdata.com/products/scrapers/scrapers-library/async-requests |
| Progress: `GET /datasets/v3/progress/{snapshot_id}` → `status` `starting`, `running`, `ready`, `failed` or `canceled`; poll until `ready`, stop on `failed`/`canceled`.                                                              | https://docs.brightdata.com/products/scrapers/scrapers-library/async-requests                                                                                    |
| Download: `GET /datasets/v3/snapshot/{snapshot_id}?format=json` returns a JSON array (without `format` it's NDJSON).                                                                                                                 | https://docs.brightdata.com/api-reference/rest-api/scraper/asynchronous-requests                                                                                 |
| List snapshots: `GET /datasets/v3/snapshots?dataset_id=…` (used as the test call; it starts no collection).                                                                                                                          | https://docs.brightdata.com/api-reference/scrapers/management-apis/get-snapshots                                                                                 |
| Scraper catalog with dataset IDs, inputs and output fields (TikTok Posts, Reddit Posts, LinkedIn posts, Facebook Pages Posts by Profile URL).                                                                                        | https://docs.brightdata.com/scrapers.json (and `scrapers/{id}.json`)                                                                                             |
| Limits: too many requests → HTTP 429; **25 × 429 within 5 minutes blocks the IP**; snapshots are kept **30 days**; TikTok media URLs are session-bound and may expire.                                                               | https://docs.brightdata.com/products/scrapers/limits                                                                                                             |
| Pricing: pay-as-you-go **$1.50 per 1,000 records**; Scale plan $499/month (384K records), then $1.30 / 1K. Bright Data's own summary says "from $0.75/1K" on higher plans.                                                           | https://brightdata.com/pricing/web-scraper , https://docs.brightdata.com/llms.txt                                                                                |
| Records returned as errors for bad inputs (for example a deleted profile) **are billed**.                                                                                                                                            | https://docs.brightdata.com/products/scrapers/scrapers-library/faqs                                                                                              |
| Free tier: **5,000 credits a month**, no card needed.                                                                                                                                                                                | https://docs.brightdata.com/general/account/billing-and-pricing/free-tier                                                                                        |
| No proxy **zone** is needed for the Scraper API ("the Scraper API, which needs no zone").                                                                                                                                            | https://docs.brightdata.com/llms.txt , https://docs.brightdata.com/api-reference/authentication                                                                  |

### How it spends money (defaults)

- Price used for estimates: **$0.0015 per record** (pay-as-you-go). Change it if your plan differs.
- **Monthly cap: $5** (`spendCaps.brightdata.monthlyUsd`). A run is refused if month-to-date cost
  **plus the maximum of runs still collecting** would pass the cap.
- Per run: **10** trend posts per term per platform, **10** posts per creator refresh, hard limit
  **100** records per run (`maxRecordsPerRun`).
- Refresh at most every **24 h** per topic or creator (manual "Refresh now" included).
- Example: a topic with 3 terms on TikTok + Reddit = 6 runs × 10 records = 60 records ≈ $0.09 per
  daily refresh ≈ $2.70/month worst case. One tracked creator ≈ $0.015 per refresh.
- Cost is booked from the records actually delivered (error records included) into the usage
  ledger (`provider = brightdata`), shown in Settings → Bright Data and `GET /v1/usage?provider=brightdata`.
- Polling: every 30 s, gives up after 60 min (`timeout`). On 429 or 5xx it backs off at least
  60 s (or `Retry-After`), so it never gets near the 25-in-5-minutes IP block.

### Who can turn it on

- Only the owner can enable Bright Data, change its key, platforms, caps or dataset IDs, or
  turn it on for a topic, subject or creator (each with a cost confirm).
- Agents (MCP / agent key) can read status (`brightdata_status`), runs (`list_brightdata_runs`)
  and usage. They can trigger runs only where the owner already turned Bright Data on, and the
  same cap and 24 h throttle apply.

### Terms risk (read this)

Bright Data collects public pages, but each platform's own terms still apply to you:

- **TikTok:** TikTok's terms prohibit unauthorized scraping, and its developer terms don't allow
  building your own creator-discovery tool. Using Bright Data for TikTok may still breach
  TikTok's terms. It has its own switch and a warning.
- **LinkedIn:** LinkedIn's User Agreement prohibits scraping, and LinkedIn has sued scrapers
  (Proxycurl, 2025). The earlier feasibility note said "do not scrape LinkedIn"; this build
  allows it **only** behind its own off-by-default switch with a warning, tracking public
  profiles you name, never people search.
- **Reddit** and **Facebook (Meta):** both restrict automated collection without permission.
  Each has its own switch and a shorter warning.

### UNVERIFIED / assumptions

- The download answering **HTTP 202** while a snapshot is still building (the client treats 202 as "not ready, poll again"; it only downloads after progress says `ready`).
- Whether listing snapshots (the test call) is always free. The docs don't list a charge.
- Exactly how `limit_per_input` interacts with `num_of_posts` per scraper. Both are sent.
- Whether the Reddit `date` values ("Past week") are applied exactly as documented.
- Whether failed or cancelled snapshots are billed. Only delivered records are booked locally.
- The output field names were read from the catalog JSON, not from a live run.
- The terms notes above are a plain reading of each platform's terms, not legal advice.
- None of this has been run against the live Bright Data API yet (all tests use mocked HTTP).

## TikTok (Desktop Login Kit + inbox upload, checked 2026-11-15)

Your own TikTok developer app. Redirect (exact): `http://127.0.0.1:4777/oauth/tiktok/callback`.
Desktop Login Kit requires 127.0.0.1 with a port and PKCE. Publishing uses the unaudited Content
Posting **inbox** path (`FILE_UPLOAD`); Direct Post is not in this build. Business Accounts API
comments/insights use a separate TikTok Accounts API app (`tiktok_business` connector) on business-api.tiktok.com. See `docs/TIKTOK.md`.

## YouTube (Data API v3 + Analytics API, checked 2026-11-15)

Your own Google Cloud OAuth client. Redirect:
`http://127.0.0.1:4777/oauth/youtube/callback` (optional alias
`http://localhost:4777/oauth/youtube/callback`). Designed for a **published, verified** consent
screen; Testing refresh tokens expire in 7 days.

### Verified

| Fact                                                                                                                                                                               | Source                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Resumable `videos.insert` with 256 KiB-multiple chunks; `thumbnails.set` for a custom thumbnail.                                                                                   | https://developers.google.com/youtube/v3/guides/uploading_a_video       |
| Shorts have no API flag; square or vertical, 3 minutes or less.                                                                                                                    | https://support.google.com/youtube/answer/10059070 and YouTube API docs |
| `status.publishAt` is only valid on a private, never-published video. Unified Social only uses it when the intended privacy is public; otherwise the local runner publishes later. | https://developers.google.com/youtube/v3/docs/videos                    |
| Default `privacyStatus` if omitted is public. Made for Kids must be declared (`selfDeclaredMadeForKids`).                                                                          | videos.insert docs                                                      |
| Quota: 100 `videos.insert` / day and 10,000 other units / day, reset at midnight Pacific Time.                                                                                     | https://developers.google.com/youtube/v3/determine_quota_cost           |
| Community posts have no Data API. Live chat is deferred in this build.                                                                                                             | no Data API resource for community posts                                |
| Analytics `adImpressions` are ads, not organic views; this app does not collect or label them as views.                                                                            | https://developers.google.com/youtube/analytics/reference               |

See `docs/YOUTUBE.md` for the exact setup steps and scope justifications.

## Security notes (all platforms)

- App secrets, access tokens and refresh tokens live only in the encrypted vault (AES-256-GCM). The
  database stores references, not values. Audit events record method, host and path with
  `access_token`, `appsecret_proof`, `client_secret` and similar parameters redacted.
- OAuth `state` is random and single-use, and expires after 10 minutes. X uses PKCE S256.
  Discovered-account lists are kept for 30 minutes in the vault, then discarded.
- Callbacks are served on loopback only, with Host checks; the server listens on localhost
  (127.0.0.1/::1).

## Character limits shown in the post editor

The Publishing editor shows a per-platform character count. Only limits checked against official
docs are shown as plain numbers; the rest are marked with "≈" in the UI and listed here as
UNVERIFIED.

| Platform  | Limit used                                      | Status                                                                                                                                                                                   |
| --------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X         | 280 characters                                  | Verified: https://docs.x.com/fundamentals/counting-characters. X weights some code points (e.g. CJK, emoji) and counts URLs as 23; the UI counts code points, so it is an approximation. |
| Instagram | 2,200-character caption, 30 hashtags, 20 @ tags | Verified: https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media (also: images JPEG only, 8 MB max). The adapter validates these.           |
| Facebook  | 63,206                                          | UNVERIFIED (commonly cited; not found on an official Meta page). Shown as ≈.                                                                                                             |
| LinkedIn  | 3,000                                           | UNVERIFIED. Shown as ≈. The adapter also checks 1 video or up to 20 images (JPG/PNG/GIF), MP4 video, never both.                                                                         |
| YouTube   | 5,000 (description; title 100)                  | Verified: https://developers.google.com/youtube/v3/docs/videos (title 100, description 5,000). The editor counts the description.                                                        |
| TikTok    | 4,000                                           | UNVERIFIED. Shown as ≈.                                                                                                                                                                  |
| Reddit    | 300 (title)                                     | UNVERIFIED. Shown as ≈. Reddit is not connectable in this build.                                                                                                                         |

## Analytics history and lifetime metrics

- **Backfill:** each account with a free history API (Facebook Page insights, Instagram account
  insights, LinkedIn time-bound statistics, YouTube Analytics) gets one `backfill_metrics` job chain
  (scheduler key `backfill_metrics:v1:<account>:start`). Each step makes 1–2 ranged requests,
  skips days already stored, upserts only, never writes point-in-time metrics (followers), and
  queues the next step 15–30 s later. Re-run with `POST /v1/sync {"kind":"backfill"}`.
- **Facebook and Instagram per-post insights** (checked 2026-12-14): each `sync_metrics` run also
  reads lifetime insights for the account's publications from the last 90 days (at most 60, newest
  first, 200 ms apart) and stores them as post-level snapshots dated today, keyed to the
  publication. Facebook: `GET /{page-post-id}/insights?metric=post_media_view,post_total_media_view_unique,post_clicks,post_reactions_by_type_total&period=lifetime`
  plus `GET /{page-post-id}?fields=shares,comments.summary(true),reactions.summary(true)`;
  `post_engagements` = reactions + comments + shares. Single-photo posts store the photo id, so it
  is resolved through the photo's `page_story_id` (fallback `{page-id}_{photo-id}`). Instagram:
  `GET /{media-id}/insights?metric=views,reach,total_interactions,likes,comments,shares,saved`
  (retried with `views,total_interactions` when the media type rejects one; media posted before
  the account went professional has no insights). Campaigns and Analytics count `post_media_view` /
  `views` as views and `post_engagements` / `total_interactions` as engagements. One failing post
  is noted in the `sync.metrics` audit and never fails the sync; a rate limit stops the per-post
  loop until the next sync. `sync_metrics` jobs accept `postDays` for a one-off wider window.
- **X and TikTok** report lifetime counts per post only. Their views/engagements are lifetime totals
  over the 20 most recent posts: shown per account, excluded from period totals and deltas, and
  charted as the day-over-day change (approximate).
- **X followers:** `GET /2/users/me?user.fields=public_metrics`, at most once per account per UTC
  day, recorded at the User: Read price ($0.01) against the X spending cap. The X post timeline
  read for metrics is likewise at most once per account per UTC day.
- **Deltas** vs the previous period compare only accounts with daily data on at least 80% of the
  previous period's days; otherwise the KPI shows "not enough history".
- **LinkedIn call budget:** the local daily budget (`config.linkedin.dailyCallsPerMember` 90,
  `dailyCallsPerApp` 450) keeps its last `publishReserve` calls (default 25, at most 30% of the
  limit) for publishing (`posts.create`, image/video uploads...). Syncs, analytics and backfills
  stop earlier. The LinkedIn backfill only runs while 30+ calls are spare and otherwise resumes
  at 01:00 UTC the next day.
