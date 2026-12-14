# YouTube setup (Google Cloud)

Checked against official Google docs on **2026-11-15**. Unified Social uses _your_ Google Cloud
OAuth client. Tokens stay in the local vault on this computer. Design this as a **published,
verified** consent screen — do not leave it in Testing. Testing refresh tokens expire after 7 days.

## Redirect URIs to register

Register these **Authorized redirect URIs** on the OAuth client (required for a Web application
client; Desktop clients also accept the loopback redirect):

- `http://127.0.0.1:4777/v1/oauth/youtube/callback` (the default Unified Social uses)
- `http://localhost:4777/v1/oauth/youtube/callback` (optional alias if you switch the redirect host)

Do not use a public HTTPS URL. The callback is served only on this computer’s loopback port
(default 4777).

## Steps in Google Cloud

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project you own (or
   pick an existing one).
2. APIs & Services → Library: enable **YouTube Data API v3** and **YouTube Analytics API**.
3. APIs & Services → **OAuth consent screen**.
   - User type: **External**.
   - App name, e.g. “Unified Social (local)”. Add your email as a developer contact.
   - Add the scopes below and justify each one on the verification form.
   - **Publish** the consent screen and complete Google’s verification for sensitive scopes. Do not
     leave the app in Testing: Testing refresh tokens expire in 7 days, and Unified Social is built
     for a production (published) client.
   - This is a local app used by you (and anyone you invite on this PC). It is not a public cloud
     service.
4. APIs & Services → Credentials → Create credentials → **OAuth client ID**.
   - Application type: **Desktop app**, or **Web application**.
   - If you choose Web application, add the redirect URIs above exactly (scheme, host, port, and
     path).
   - Copy the Client ID and Client secret into Setup → YouTube in Unified Social, then click
     Connect. Sign in with the Google account that owns the channel. If that account has more than
     one channel (including Brand Accounts), pick the ones to add to the workspace.

## Scopes to justify

| Scope                                                   | Why Unified Social needs it                                                                                       |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `https://www.googleapis.com/auth/youtube.upload`        | Upload long-form videos and Shorts, set metadata, and set a custom thumbnail (`videos.insert`, `thumbnails.set`). |
| `https://www.googleapis.com/auth/youtube.force-ssl`     | List the channel’s videos, read comment threads, reply, and moderate comments (hold / approve / reject).          |
| `https://www.googleapis.com/auth/yt-analytics.readonly` | Daily views, watch time, subscribers gained/lost, likes, comments and shares for the Analytics dashboard.         |

Official references:

- OAuth 2.0: https://developers.google.com/identity/protocols/oauth2
- Sensitive scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Upload guide (Desktop + `http://localhost`): https://developers.google.com/youtube/v3/guides/uploading_a_video
- Data API: https://developers.google.com/youtube/v3/getting-started
- Analytics API: https://developers.google.com/youtube/analytics
- Quota costs: https://developers.google.com/youtube/v3/determine_quota_cost

## Scheduling, Shorts, and fields

- **Approve still applies before anything publishes.** When you approve a scheduled YouTube post
  whose intended privacy is **public**, Unified Social uses YouTube’s `status.publishAt` (the video
  is uploaded as private and YouTube publishes it publicly at that time, even if this computer is
  off). Unlisted or private scheduled posts use the **local runner** instead, because `publishAt`
  historically publishes the video as public. That choice is encoded in `canNativeSchedule`.
- **Shorts** have no API flag. YouTube treats a square or vertical video of 3 minutes or less as a
  Short. The editor auto-detects that and also has an explicit toggle that warns if the file does
  not qualify.
- **Made for Kids** is an explicit field and defaults to No (`selfDeclaredMadeForKids: false`
  unless you check it).
- **Altered or synthetic content** disclosure defaults to off and is only sent when you turn it on.
- **Community posts** are not available through the API (a note is shown in the editor). Create
  those on YouTube itself. Live chat is not connected in this version.

## Quota

The default free quota is **100 `videos.insert` uploads per day** and **10,000 units per day** for
other Data API methods, resetting at midnight Pacific Time. Unified Social tracks usage locally
in `api_quota_usage` and refuses a call that would go over, with a clear error. Intermediate
resumable upload chunks do not consume another `videos.insert` unit. Request a quota increase in
Google Cloud only if you outgrow that. Check current usage with `GET /v1/usage?provider=youtube`
or the `get_usage` MCP tool.

Analytics data lags 2–3 days, so each daily sync re-reads a rolling 30-day window and upserts
every returned day; a one-time backfill (job `backfill_metrics`) loads about 400 days of history in
one report call. Subscriber counts are point-in-time and are stored from the day of each sync.

Analytics uses the YouTube Analytics API (views, `estimatedMinutesWatched`, subscribers
gained/lost, likes, comments, shares). **Ad impressions are not collected** and are never labelled
as views. Subscriber count for the Followers KPI comes from `channels.list` `statistics.subscriberCount`.
