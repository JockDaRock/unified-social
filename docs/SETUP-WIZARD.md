# Setup wizard: connecting your accounts

Unified Social uses developer apps that **you** create and own ("bring your own keys"). App IDs
and secrets, plus every access and refresh token, are stored only in the encrypted vault in your
data dir. They are never written to `config.json`, logs or audit events. OAuth runs entirely on
your computer: the platform redirects your browser back to the local service at
`http://127.0.0.1:4777` (or `http://localhost:4777` for Meta). Instagram Login is the one exception:
Meta wants an `https` redirect there, so it uses `https://localhost:4778` (see section 1b).

Start the app (`npm start`). On first run the browser opens at **Setup** (`#/setup`), which lists
each platform with its status: _not configured_, _app saved_ or _N accounts connected_.

**Workspaces.** Everything you connect lands in the **current workspace**, shown in the top-bar
switcher. Developer apps are shared by every workspace, so you create each app once; then switch to
another workspace (or **New workspace…** in the switcher) and connect that brand's accounts. An
account connected in another workspace is greyed out in the picker (it names the workspace).

**Manage accounts across workspaces.** On **Accounts**, each account has:

- **Move to workspace…**: moves it with its inbox, analytics, sync history and settings. The dialog
  shows how many unpublished posts here target it; they drop it as a target (a post left with no
  account goes back to Draft). Published posts stay. No reconnect needed.
- **Duplicate to workspace…**: uses the same account in both workspaces through one shared
  connection. A token refresh or reconnect applies to both; the inbox and analytics are shared; X is
  synced once, so there's no extra X API cost. Posts stay separate per workspace.
- A shared account shows **Shared with …**, and its button reads **Remove from workspace**: it
  leaves this workspace only and stays connected in the others.

Only you (the owner) can do this; agent keys and MCP tools can't.

> The redirect URIs below assume the default port **4777**. If you start with `--port`, the wizard
> shows the URI for that port, and you must register that one instead. Keep the port fixed after you
> connect.

## 1. Facebook Pages and Instagram (one Meta app)

One Meta app covers Facebook Pages **and** the Instagram professional (Business or Creator)
accounts linked to those Pages. Instagram is reached through its linked Page, using the
"Instagram API with Facebook Login".

**You need:**

- A Facebook account with full control (or the Create content, Manage and Moderate tasks) of each
  Page.
- For Instagram: an Instagram Business or Creator account linked to one of those Pages.
- A Meta developer account (https://developers.facebook.com/).

**Steps**

1. Go to https://developers.facebook.com/apps and choose **Create app**. Pick the Business type,
   or the use cases for managing Pages and Instagram. _(Meta renames these choices often; the
   exact labels are unverified.)_
2. Add the **Facebook Login for Business** product. Plain Facebook Login also works.
3. In the login product's **Settings**, add this exact URI under **Valid OAuth Redirect URIs**:

   ```
   http://localhost:4777/v1/oauth/meta/callback
   ```

   If Meta rejects it, switch the wizard's redirect host to `127.0.0.1` and register
   `http://127.0.0.1:4777/v1/oauth/meta/callback` instead. Or use **Paste a token** (see below).
   _(Unverified: whether Meta accepts an http localhost/127.0.0.1 redirect for your app. See
   PLATFORM-NOTES.)_

4. _Optional:_ under **Facebook Login for Business → Configurations**, create a configuration
   (User access token, with the permissions below). Paste its **Configuration ID** into the
   wizard. If you skip this, the wizard sends the permissions as a `scope` list instead.
5. Under **App settings → Basic**, copy the **App ID** and **App Secret**. Paste them into the
   wizard under **Setup → Facebook & Instagram** and click **Save**.
6. Leave the app in **Development mode**. For your own Pages and Instagram accounts you don't need
   App Review (see "Meta review" below).
7. Click **Connect with Facebook**. In Meta's dialog, select every Page and Instagram account you
   want. You return to the wizard, which lists the discovered Pages and linked Instagram accounts.
   Tick the ones to add (**Select all** ticks every one), then click **Connect N accounts to
   <workspace>**. They are all connected at once, each with its own Page token. Missing a Page?
   Click **Add another account**, choose **Edit settings** in Meta's dialog and share more Pages;
   accounts you already connected are updated, never duplicated.

**Permissions requested:** `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`,
`pages_manage_engagement`, `pages_read_user_content`, `read_insights`, `business_management`,
`instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`,
`instagram_manage_insights`.

**Paste-a-token fallback:** in Graph API Explorer (https://developers.facebook.com/tools/explorer/)
select your app, add the permissions above and choose **Generate Access Token**. Paste the
**User** token into the wizard. Unified Social exchanges it for a long-lived token using your app
secret, then shows the same account picker.

**Tokens:** the short-lived user token is exchanged for a long-lived one. Page tokens obtained from
a long-lived user token don't have an expiry date, so there is nothing to refresh. If a token is
invalidated (password change, removed app or permission), the account shows **Needs reconnect**.
Click **Connect** again to fix it.

### Meta review (even for your own use)

- **Development mode + Standard Access** covers Pages and Instagram accounts owned by people who
  have a role on your app. As the app creator you are its admin, so no App Review is needed to
  manage your own accounts.
- **App Review / Advanced Access** is needed only to manage accounts of people with no role on
  your app, or to switch the app to Live mode.
- Meta's IG content-publishing docs say your app may need **Page Publishing Authorization (PPA)**
  if the Page requires it. Meta may prompt you to complete it in Meta Business Suite.
- _Unverified:_ whether Page posts made by a Development-mode app are visible to the public. If
  they aren't, you'll need to switch to Live mode, which requires App Review of the permissions.

### Trends and Influencers (optional)

- **Instagram hashtag trends** need the **Instagram Public Content Access** feature on your Meta
  app (https://developers.facebook.com/docs/features-reference/instagram-public-content-access).
  It goes through App Review and needs business verification:
  1. In the App Dashboard, open **App Review → Permissions and Features**.
  2. Find **Instagram Public Content Access** and click **Request advanced access**.
  3. Complete **business verification** when Meta asks. Then submit the request with a short
     screencast of the Trends page.

  _(Meta renames these labels often; the wording above is unverified.)_ Until the feature is
  approved, Trends shows Instagram's error under "Last refresh had problems".

- **Instagram influencers** (Business Discovery) use `instagram_basic`,
  `instagram_manage_insights` and `pages_read_engagement`, which the connector already requests.
  **No reconnect is needed.**
- Both need an Instagram account connected through **Facebook Login** (this section). Accounts
  connected with Instagram Login (section 1b) can't use hashtag search or Business Discovery.

## 1b. Instagram with Instagram Login (no Facebook Page needed)

**Instagram (Instagram Login)** is a second way to connect Instagram. You sign in with Instagram
itself, so the account does not need a linked Facebook Page. It has the same features as the
Facebook Login connector: publishing, inbox (posts, comments, replies, mentions), analytics and
post listing. Use one connector or the other for a given Instagram account, not both (see
"Duplicates" below).

**You need:**

- An Instagram **professional** account (Creator or Business), and it must be **public**.
- A Meta developer account (https://developers.facebook.com/).

**Personal accounts are not supported.** The Instagram API only works with professional accounts.
A **Creator** account is free and you can switch back later. In the Instagram app: go to your
profile, tap the menu (**Settings and activity**), then **For professionals > Account type and
tools > Switch to professional account**. Pick a category, tap **Switch**, choose **Creator**, then
**Next**. A private account becomes public when you switch. Meta's help page:
https://help.instagram.com/502981923235522/. If you connect a personal account anyway, the picker
shows it greyed out with this explanation.

### Steps in the Meta dashboard

The wizard step is **Setup > Instagram (Instagram Login)** (`#/setup/instagram_login`), or
**Accounts > Instagram > Add with Instagram Login**. Dashboard labels are Meta's and change
often; the wording below is from Meta's docs as of 2026-10-23.

1. **Create a separate app.** Open https://developers.facebook.com/apps, click **Create app**,
   choose the use case **Other**, then the app type **Business**, and add the **Instagram**
   product. Use a new app even if you already have one for the Facebook Login connector: Meta
   allows only one Instagram setup per app.
2. **API setup with Instagram login.** In the app's Instagram use case, open **API setup with
   Instagram login** and add the permissions `instagram_business_basic`,
   `instagram_business_content_publish`, `instagram_business_manage_comments` and
   `instagram_business_manage_insights`.
3. **Add your Instagram account.** Under **Generate access tokens**, click **Add account** and sign
   in with your Instagram account. In Development mode only accounts with a role on the app can
   connect.
4. **Register the redirect URL.** Under **Set up Instagram business login**, open **Business login
   settings** and add this to **OAuth redirect URIs**, exactly:

   ```
   https://localhost:4778/v1/oauth/instagram_login/callback
   ```

   (The port is the app port + 1. With `--port 5000` it is `https://localhost:5001/...`; the
   wizard always shows the right one.) Save.

5. **Copy the Instagram app ID and secret** from the same page into the wizard and click **Save
   app**. These are the **Instagram app ID / Instagram app secret**, not the Facebook App ID and
   secret under App settings > Basic. The wizard checks that the ID is numeric.
6. **Connect.** Click **Connect with Instagram**, sign in and approve. The account appears in the
   picker; click **Connect**.

### Why https, and the certificate warning

Meta requires an `https` redirect URL for Instagram Login (see `docs/PLATFORM-NOTES.md`; this is
not stated plainly in Meta's docs). The simplest local option, with nothing to install:

- When an Instagram Login app is saved, the app starts a tiny **https listener on
  `localhost:4778`** (port + 1), bound to `127.0.0.1` and `::1` only.
- It serves **only** `/v1/oauth/instagram_login/callback` and immediately redirects the browser to
  the normal local callback on `http://127.0.0.1:4777`, which checks the OAuth `state` and
  finishes the sign-in. Every other path gets 404.
- It uses a **self-signed certificate made on your computer** for `localhost` (EC P-256, valid
  ~13 months, renewed automatically 30 days before it expires). It is kept in the encrypted vault.
  Nothing is added to your system's trusted certificates.

Because the certificate is not from a public authority, your browser warns the first time
("Your connection is not private"). Choose **Advanced**, then **Continue to localhost**. That is
safe here: the page is on your own computer and only forwards the one-time code to the app.

**Prefer not to click through the warning?** After approving on Instagram, if the browser shows an
error page instead, copy the full address from the address bar (it starts with
`https://localhost:4778/v1/oauth/instagram_login/callback?code=`) and paste it into **"Browser showed
an error after approving? Paste the redirected URL"** on the wizard page, then click **Finish
connecting**. The code works once and expires after 1 hour.

If the listener cannot start (e.g. port 4778 is in use), the wizard says so; the paste option still
works.

### Tokens and "Needs reconnect"

Instagram Login gives a long-lived token that lasts **60 days** and can be refreshed once it is at
least 24 hours old. The app refreshes it automatically (an hourly `refresh_tokens` job) once fewer
than 30 days are left, so you never have to. You can also click **Refresh** on the account. If
Meta refuses the refresh (e.g. you changed your password or removed the app), or the token has
already expired, the account shows **Needs reconnect**: click **Reconnect** and sign in again.
Network errors are retried every hour.

### Duplicates

An Instagram account can be connected through only one connector at a time. If it is already
connected through **Facebook + Instagram** (Facebook Login), the picker greys it out and names the
other connector; disconnect it there first. The match is by Instagram user id, and by username as
a fallback (Meta does not document whether both logins return the same id).

### Limits compared with Facebook Login

- Videos and reels must be reachable by URL; the resumable upload of a local video file is only
  available to apps using Facebook Login. With internet mode on, uploaded videos are shared
  through a temporary public media link (docs/MEDIA.md); otherwise the post editor shows an error.
- Inbox and analytics use the same endpoints, on `graph.instagram.com` instead of
  `graph.facebook.com`; see `docs/PLATFORM-NOTES.md` for what is verified.

## 2. X

X API access is **pay-per-use**, billed to your X developer account. Unified Social estimates each
call's cost from X's published prices and enforces a monthly cap that you set (default $5.00).
Once the cap is reached, it blocks further X calls until the next calendar month (UTC).

1. Go to https://console.x.com, sign in and add credits or billing. Click **Create App**.
2. In the app's authentication settings _(screen name unverified)_, turn on **OAuth 2.0** and set
   app permissions to **Read and write**. Then choose an app type:
   - **Native App** is a public client: PKCE only, no secret.
   - **Web App / Automated App or Bot** is a confidential client: PKCE plus a Client Secret.
3. Add this exact **Callback URI / Redirect URL**:

   ```
   http://127.0.0.1:4777/v1/oauth/x/callback
   ```

   X requires `127.0.0.1`, not `localhost`, for local development.

4. Under **Keys and tokens**, copy the **OAuth 2.0 Client ID** (not the API Key). For a
   confidential app, also copy the **Client Secret**. Paste them into **Setup → X**, set your
   monthly cap and click **Save**.
5. Click **Connect with X** and approve.
6. **More X accounts:** X signs in one account per login. Switch to the other account on x.com
   (or log out there), then click **Add another account** (Setup → X or Accounts) and approve again.
   Each account gets its own tokens, and the scheduler always posts with the variant's own account.

**Scopes requested:** `tweet.read tweet.write users.read offline.access media.write`.
`offline.access` provides a refresh token. Access tokens last 2 hours and are refreshed
automatically, or with **Refresh** on the account row.

Also set a spending limit in the X Developer Console. Unified Social's counter is an estimate;
X's billing is authoritative.

### Trends and Influencers on X (optional, billed)

X search for Trends is **off for every topic** until you turn it on yourself on the Trends page
(the switch shows the estimated cost first: about $0.155 per term per refresh, at most one refresh
a day). Tracking an X creator costs about $0.06 per lookup. Both count against the monthly cap
above. No new scopes are needed (`tweet.read` and `users.read` are already requested).

## 2b. LinkedIn (personal profile, and Pages with the Community Management API)

LinkedIn needs **two separate developer apps**, because LinkedIn grants the Community Management
API (CMA) only to an app that has no other products. Set up the first one today; the second is
optional and needs LinkedIn's approval.

|                        | Personal app (Setup > **LinkedIn (personal profile)**)                   | CMA app (Setup > **LinkedIn Pages (Community Management)**)                                                 |
| ---------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Products               | Share on LinkedIn + Sign In with LinkedIn using OpenID Connect (instant) | Community Management API (reviewed)                                                                         |
| Scopes requested       | `openid profile w_member_social`                                         | only the ones you tick (what the app's Auth tab lists)                                                      |
| Profile                | publish text, link, image, video; scheduled by the app                   | same, plus profile analytics                                                                                |
| Pages                  | —                                                                        | publish, Inbox (comments, replies, mentions), reply as the Page after approval, analytics + daily snapshots |
| Inbox for your profile | none: LinkedIn closed `r_member_social`                                  | none                                                                                                        |

### Personal app: Developer Portal steps

1. Open https://www.linkedin.com/developers/apps > **Create app**. App name (must not contain
   "LinkedIn"), **LinkedIn Page** (every app must be linked to a Page; create a free one at
   https://www.linkedin.com/company/setup/new/ if needed), **App logo**, tick the legal agreement,
   **Create app**.
2. **Settings** tab > **Verify** next to the Page > open the link as a Page admin > **Verify**.
3. **Products** tab > **Request access** on **Share on LinkedIn** and on **Sign In with LinkedIn
   using OpenID Connect** (approved instantly).
4. **Auth** tab > OAuth 2.0 settings > pencil next to **Authorized redirect URLs for your app** >
   add the URL shown in the wizard (`http://localhost:4777/v1/oauth/linkedin/callback` by default) >
   **Update**. The scopes list should now show `openid`, `profile`, `email`, `w_member_social`.
5. Copy **Client ID** and **Primary Client Secret** into the wizard > **Save app** > **Connect**.

### CMA app: Developer Portal steps

1. **Create app** again: a **new** app linked to your company's Page.
2. **Settings** > **Verify** with a super admin of the Page.
3. **Products** > **Request access** on **Community Management API** and fill in the access form
   (legal name, registered address, business email, website, privacy policy, use case such as
   "publish to and manage comments on our own Pages, plus Page analytics"). Confirm the business
   email.
4. Wait for **Development tier** approval. The Auth tab then lists the CMA scopes.
5. **Auth** tab: add `http://localhost:4777/v1/oauth/linkedin_cma/callback`, copy Client ID and
   Primary Client Secret into the wizard.
6. In the wizard, tick exactly the scopes the Auth tab lists, **Save app**, **Connect**, then pick
   the Pages (and your profile) in the picker. One sign-in covers every Page you administer.
7. Later, for more than 500 calls a day: request the **Standard tier** (screen recording, test
   credentials, product overview).

If http://localhost is refused, choose **127.0.0.1** as the Redirect host. If the browser can't
reach the app after you approve, copy the address bar into **Paste the redirected URL**.

### Tokens, limits and "needs approval"

- Access tokens last **60 days**. Only LinkedIn-approved partners get refresh tokens; when one is
  granted the app refreshes on its own, otherwise the account shows **Needs reconnect** 7 days
  before expiry: press **Connect** again.
- Pages from one CMA sign-in share a token; reconnecting one updates the others.
- Development tier allows 100 calls per member and 500 per app per day. The app keeps a local
  budget (90 and 450, `linkedin` in config) and stops syncing for the day before LinkedIn's limit;
  the Page Inbox syncs every 180 minutes by default (Settings, `linkedinInboxMinutes`).
- Anything that needs a scope your app doesn't have shows **needs Community Management API
  approval** on the account instead of an error.
- Bright Data's LinkedIn option (public data for Trends and Influencers) is separate and unchanged.

## 2c. YouTube (your own Google Cloud project)

Full steps, redirect URIs and scope justifications: `docs/YOUTUBE.md`.

1. Create a Google Cloud project and enable **YouTube Data API v3** and **YouTube Analytics API**.
2. Configure the OAuth consent screen (External), **publish** it, and complete verification for the
   sensitive YouTube scopes. Do not leave it in Testing.
3. Create an OAuth client (Desktop or Web). For Web, register
   `http://127.0.0.1:4777/v1/oauth/youtube/callback` and optionally
   `http://localhost:4777/v1/oauth/youtube/callback`.
4. Paste the client ID and secret into Setup → YouTube, then Connect and pick channels.

YouTube can use native `publishAt` scheduling only when the intended privacy is public; unlisted
and private scheduled posts use the local runner. Shorts are auto-detected (and can be toggled).
Community posts are not available via the API.

## 2d. TikTok (your own Desktop Login Kit app)

Full steps and the redirect URI: `docs/TIKTOK.md`.

1. Create a TikTok app. Enable Desktop Login Kit and the Content Posting API.
2. Register the redirect URI exactly: `http://127.0.0.1:4777/v1/oauth/tiktok/callback` (127.0.0.1 +
   port; PKCE is required).
3. Paste the Client Key and Client Secret into Setup → TikTok, then Connect.
4. Publishing sends a draft to the TikTok inbox — finish the post in the TikTok app.
5. Comments and official insights: after TikTok approves a separate app on business-api.tiktok.com,
   connect it under Setup → TikTok Accounts API from https://social.example.com. Register
   `https://social.example.com/v1/oauth/tiktok_business/callback/` (trailing slash required).

## 3. Manage accounts

**Accounts** groups the current workspace's accounts by platform (Facebook Pages, Instagram, X),
with **Add another account** on each. **Setup → platform** lists them as well. Each row shows its
status: _connected_,
_needs reconnect_, _error_ or _disconnected_.

- **Check** verifies the token. Meta uses `debug_token`. X makes no billed call: it checks the
  token's expiry and refreshes it if needed.
- **Refresh** gets a new access token (X only; Meta Page tokens don't expire).
- **Disconnect** deletes the tokens from the vault and marks the account disconnected. Its posts
  and analytics history are kept. For X it also revokes the token at X (best effort; API:
  `DELETE /v1/accounts/:id?revoke=false` skips that). Meta has no per-Page revoke, so remove the
  app from your Facebook settings if you want to cut access
  entirely.
- Removing a developer app (the **Remove app** button) is refused while any connected account
  still uses it.

## 4. AI settings (optional, off by default)

**Settings → AI** has these fields:

- Enable toggle.
- Provider style: `openai` (any OpenAI-compatible endpoint), `anthropic` or `ollama`.
- Base URL.
- API key (stored in the vault, never shown again).
- Model.

**Test** sends one tiny prompt and shows the reply or the error. Nothing is sent to any AI
provider unless AI is enabled.

## 4b. Bright Data (optional, paid, off by default)

Bright Data is a paid service that collects **public** posts from sites with no free search API.
Here it adds TikTok and Reddit posts to Trends, TikTok creator search, and tracking of TikTok,
LinkedIn and Facebook Page creators by link. It never uses your logins or cookies. Only the owner
can turn it on; agents can't.

**Terms risk.** TikTok, LinkedIn, Reddit and Meta don't allow automated collection without
their permission. Using Bright Data for them may still breach their terms. Each platform has its
own switch, off by default, and TikTok and LinkedIn show a warning you must confirm.

Steps:

1. Create a Bright Data account at https://brightdata.com. The free tier gives 5,000 credits a
   month with no card (https://docs.brightdata.com/general/account/billing-and-pricing/free-tier).
   After that it's pay-as-you-go, $1.50 per 1,000 records
   (https://brightdata.com/pricing/web-scraper).
2. Create an API key under **Account settings → Users and API keys**
   (https://brightdata.com/cp/setting/users). You **don't need a zone**; zones are only for proxies.
3. In Unified Social open **Settings → Bright Data** (or the optional Bright Data step in the
   setup wizard). Paste the key and press **Test connection**. The key goes into the encrypted
   vault and is never shown again. The test only lists snapshots; it starts no collection.
4. Check the **dataset IDs** under _Dataset IDs (advanced)_. They are filled in from Bright
   Data's scraper catalog: TikTok Posts `gd_lu702nij2f790tmv9h`, Reddit Posts
   `gd_lvz8ah06191smkebj4`, LinkedIn posts `gd_lyy3tktm25m4avu764`, Facebook Pages Posts by
   Profile URL `gd_lkaxegm826bjpoo9m5`. If Bright Data changes them, find the current ID in the
   Control Panel scraper library (https://brightdata.com/cp/scrapers/browse; open a scraper and
   copy the ID that starts with `gd_`) or in https://docs.brightdata.com/scrapers.json.
5. Set your **monthly cap** (default $5) and limits (default 10 posts per term, 10 per creator,
   at most 100 records per run, refresh at most every 24 hours). The page shows the estimate.
6. Turn on **Use Bright Data**, then each platform you want, and confirm any warning.
7. Turn it on where you want it: on a topic (Trends → topic → Bright Data switch), for creator
   search on a topic (Influencers), or per tracked creator (**Daily** switch). Each switch shows
   the estimated cost before it saves.

Runs start in the background and finish in 30 seconds to a few minutes; a "collecting…" label
shows until then. Cost appears under **This month** in Settings → Bright Data and in
`/v1/usage?provider=brightdata`. When the cap is reached, new runs are refused until next
month. Details and open questions: [`PLATFORM-NOTES.md`](PLATFORM-NOTES.md#bright-data-checked-2026-10-23).

## 5. Publishing, approvals and agents

- Posts start as **draft**, or as **suggested** when an agent or AI proposed them. Nothing is
  published until **you** click **Approve** and then **Schedule** or **Publish now**.
- **Facebook:** text, link and single- or multi-image posts scheduled 10 minutes to 30 days ahead
  use Meta's native scheduling (`scheduled_publish_time`). Your computer can be off at post time.
- **X and Instagram:** posts are published by the local job runner at the scheduled time, so the
  service must be running. If it was off, the post is held as **missed** for you to decide (the
  default policy).
- Instagram publishes from a public media URL: Meta's servers fetch the file. JPEG images only
  (PNG uploads are converted). Uploaded files work when Unified Social is publicly hosted
  (internet mode): they get a temporary signed link at publish time (docs/MEDIA.md).
  Before publishing, the app checks Instagram's rolling 24-hour publishing limit.
- In the post editor, pick platforms, and when a platform has several accounts in the workspace,
  the exact accounts (chips under **Publish to**). Each account gets its own variant.
- The MCP server uses a separate agent key per workspace. Agents can read accounts, the board, the inbox,
  analytics and usage. They can propose and edit drafts and draft replies. They **cannot**
  approve, schedule, publish, send replies, connect accounts or change settings; the API refuses
  with `403 owner_only`.
- Every external API call is recorded in the audit log, with tokens and secrets redacted from
  URLs.
