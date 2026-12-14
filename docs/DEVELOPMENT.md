# Development guide

Unified Social is a local-first app: a Node.js background service that serves a local REST API,
the web UI and a job runner on `127.0.0.1`, plus a stdio MCP server for local AI agents.
Everything is plain JavaScript (ESM). There is no TypeScript and no cloud backend.

## Requirements

- Node.js **22.12+** (tested on **24.22.1 LTS**; Vitest 5 needs 22.12+). `.nvmrc` pins 24.
- `better-sqlite3` is pinned to the 12.x line. Its install script (`prebuild-install`) downloads a
  prebuilt binary, so no C++ toolchain is needed on common platforms. npm 11's install-script
  approval is recorded in the root `package.json` under `allowScripts`. If you bump
  better-sqlite3, re-run `npm install-scripts approve better-sqlite3`.
  (13.x was tried first: with a lockfile, npm tried to compile it with node-gyp and failed
  without `make`/`g++`.)
- npm 10+ and git.

## Run it

```bash
npm install          # installs all workspaces
npm test             # Vitest smoke tests
npm run lint         # ESLint
npm run format:check # Prettier
npm start            # builds the web UI into build/local/web, then runs `unified-social start`
npm run serve        # start without rebuilding the UI
```

For a clean, isolated, copy/paste procedure that boots the dashboard, API, OAuth callbacks, HTTP MCP, jobs and scheduler together, see [Local debugging](LOCAL-DEBUGGING.md).

The CLI directly:

```bash
node packages/cli/bin/unified-social.js start [--port 4777] [--no-open] [--data-dir DIR] [--verbose]
node packages/cli/bin/unified-social.js start --lan [--lan-port 4780] [--lan-http]   # network mode (docs/NETWORK.md)
node packages/cli/bin/unified-social.js token          # print the local API token
node packages/cli/bin/unified-social.js token --url    # print the UI URL with the one-time token
node packages/cli/bin/unified-social.js mcp            # MCP server over stdio
```

Once the package is published (not yet), the same commands will run as `npx unified-social start`.

Check that it's running:

```bash
curl http://127.0.0.1:4777/v1/health
curl -H "Authorization: Bearer $(node packages/cli/bin/unified-social.js token)" http://127.0.0.1:4777/v1/posts
curl http://127.0.0.1:4777/v1/openapi.json
```

UI hot reload: run the service (`npm run serve -- --no-open`), then `npm run dev:web`, and open
`http://127.0.0.1:5173/#token=<token>`. Vite proxies `/v1` to the service.

### Connect an MCP client (e.g. Claude Desktop or Cursor)

The service must be running. Example MCP config:

```json
{
  "mcpServers": {
    "unified-social": {
      "command": "node",
      "args": ["/absolute/path/to/unified-social/packages/cli/bin/unified-social-mcp.js"]
    }
  }
}
```

Tools: `health`, `list_workspaces`, `setup_status`, `list_accounts`, `list_posts`, `get_post`,
`propose_post`, `create_post_draft`, `update_draft`, `list_inbox` (filter with `type`:
`post`, `comment`, `reply`, `mention` or `needs_reply`, and `platform`), `get_post_thread`, `draft_reply`,
`get_analytics`, `get_user_analytics` (by user; `userId` or `"unknown"` for one person's posts), `get_usage` (`provider`: `x` or `brightdata`), `brightdata_status`,
`list_brightdata_runs`, plus Trends and Influencers: `list_topics`, `add_topic`, `get_trends`,
`refresh_topic`, `get_trend_suggestions`, `add_trend_suggestion`, `add_suggestion_to_kanban`
(creates a _suggested_ post on the board), `search_influencers`, `save_influencer`,
`get_influencer`, `get_engagement_replies`, `draft_engagement_reply` and
`queue_engagement_reply` (creates a draft reply post; nothing is sent). Agents can't turn on
billed X search for a topic, turn on Bright Data (anywhere) or use in-app AI; those stay
owner-only. Agents can refresh a topic or creator that the owner already put on Bright Data, within
the same cap and daily limit. Every workspace-scoped tool takes an optional `workspace` (id or
name, from `list_workspaces`); without it the tool uses the first workspace the server has a key
for.

The MCP server authenticates with **agent keys**, one per workspace (`config.workspaceAgentTokens`,
`{"<workspaceId>": "<key>"}`). `unified-social mcp` loads all of them, re-reading `config.json`
on each call so new workspaces and rotated keys work without restarting the client;
`unified-social mcp --workspace 2` (or `2,3`) limits it to those workspaces. The server only lets
an agent key call routes marked `config: { agent: true }`: reads, creating and editing drafts,
and drafting replies, and only inside its own workspace (`403 workspace_forbidden` otherwise).
Approving, scheduling, publishing, sending replies, connecting accounts, managing workspaces and
changing settings are owner-only and stay in the UI (`403 owner_only`). The legacy
`config.agentToken` is the Default workspace's key, so existing MCP configs keep working.

**HTTP MCP.** The service also serves Streamable HTTP MCP at `POST /v1/mcp`
(`http://127.0.0.1:4777/v1/mcp`, and on the LAN listener in network mode). Send
`Authorization: Bearer <workspace agent key>`. It is stateless, and one key means one workspace.
Each request builds the same MCP server as stdio (`handleStreamableHttp` in
`@unified-social/mcp`), whose API client calls the app's own `/v1` through `app.inject`, so the
guardrails are the same. The CLI injects the handler (`startServer({ mcpHttp })`), which keeps
`server` free of a dependency on `mcp`. Client configs for Claude Code, Claude Desktop and
Cursor (and which were tested) are in [`NETWORK.md`](NETWORK.md).

## Network mode

See [`NETWORK.md`](NETWORK.md). In code:

- `buildServer({ lanListener: true, https })` builds the LAN app. Its onRequest hook enforces
  private source IPs, the LAN Host/Origin allowlist (`lanHostCheck`), the failed-auth lockout,
  `pc_only` for OAuth and `config.localOnly` routes, and paired-device tokens instead of the
  owner token.
- `startServer` attaches the listener controller (`svc.network.controller.apply()`).
- `services/network.js` holds the settings, pairing and devices.
- `local-tls.js` (`lanTls`) makes the CA and the server certificate.
- `routes/network.js` has the routes.
- Tests: `packages/server/test/network.test.js` (including real TLS and an SDK MCP client),
  `packages/cli/test/lan.test.js` and `packages/web/test/network-ui.test.jsx`.

## Users, roles and tokens

See [`USERS-AND-ROLES.md`](USERS-AND-ROLES.md). In code: `core/src/permissions.js` (capability
map), `server/src/route-caps.js` (every route → capability; unmapped = owner-only),
`authenticate()` / `accessFor()` in `server/src/index.js`, `services/users.js`,
`routes/users.js`, `core/src/backup.js` (`backupBeforeMigrate`, `verifyData`). Tests:
`server/test/roles.test.js`, `mcp-roles.test.js`, `migration-safety.test.js`,
`core/test/permissions.test.js`, `cli/test/admin.test.js`, `web/test/users-ui.test.jsx`.

## Workspaces

Migration `004_workspaces.sql` adds a `workspaces` table and a `workspace_id` column (default 1)
to the per-workspace tables. Upgrading creates **Default** (id 1) and assigns everything that
already exists to it; no rows are rebuilt or deleted and vault secrets are untouched
(`packages/core/test/workspaces-migration.test.js`). A pre-0.3 `workspaceName` setting becomes the
Default workspace's name on first start.

| Per workspace                                            | Shared by the whole install                     |
| -------------------------------------------------------- | ----------------------------------------------- |
| Social accounts and their tokens                         | Developer apps (X, Meta client id/secret)       |
| Posts, variants, jobs, approvals, publications, metrics  | AI settings, timezone, owner name, Example data |
| Inbox items and reply drafts                             | X monthly spend cap and usage ledger            |
| Analytics                                                | Local owner token (UI/CLI)                      |
| Trends / influencer topics and signals                   |                                                 |
| Audit log (install-wide events have `workspace_id` NULL) |                                                 |
| Agent (MCP) key                                          |                                                 |
| OAuth states and pending account pickers                 |                                                 |

Webhooks don't exist yet; when they do they belong to a workspace.

**Context.** One mechanism: the `X-Unified-Social-Workspace: <id>` request header. The owner
token may send any workspace id (none = the oldest workspace); an agent key is fixed to its own
workspace. `onRequest` in `packages/server/src/index.js` resolves it into `req.workspace`, and a
`preHandler` 404s any `/accounts/:id`, `/posts/:id`, `/inbox/:id`, `/reply-drafts/:id` or
`/topics/:id` that belongs to another workspace (`services/scope.js`). Errors: `400` malformed
header, `404 workspace_not_found`, `403 workspace_forbidden`. The UI keeps the current workspace in
`localStorage` (`unified-social.workspace`) and sends the header on every call (`src/api.js`).

**API.** `GET/POST /v1/workspaces`, `GET/PATCH/DELETE /v1/workspaces/:id`,
`GET /v1/workspaces/:id/accounts`, `POST /v1/workspaces/:id/agent-key/rotate`. Delete needs
`{"confirmName": "<exact name>"}`, refuses the last workspace (`409`), revokes and deletes the
workspace's account tokens from the vault, deletes its rows and agent key, and writes an
install-wide `workspace.delete` audit event. `/v1/audit-events?includeInstall=true` (owner)
adds install-wide events.

**Accounts.** A workspace can hold any number of accounts per platform. The Meta login lists every
Page and linked Instagram account you shared, and the picker connects any subset at once (each
gets its own token). X signs in one account per login, so you repeat Connect for each one. The
duplicate rule, keyed on `(platform, external_id)`:

- Already in this workspace: reconnecting updates that account (new token), never a duplicate.
- Connected in another workspace: blocked with `409` and a message naming that workspace; the
  picker shows it greyed out. Use **Move to workspace…** or **Duplicate to workspace…** instead
  (next section).
- Disconnected in another workspace: allowed. The old row is archived (its `external_id` gets an
  `:archived:<id>` suffix, history stays with the old workspace) and a fresh row is created here.

The scheduler and syncs run across all workspaces and always use the token of the variant's own
account.

## Moving and sharing accounts between workspaces

Accounts page, per account: **Move to workspace…** and **Duplicate to workspace…** (workspace
picker, then a confirm with what will happen). API, all **owner only** (agent keys get `403
owner_only`, and the MCP server has no tool for them), all audit-logged in both workspaces
(`account.move`, `account.duplicate`, `account.unshare`):

- `GET /v1/accounts/:id/transfer-preview?mode=move|duplicate|remove&targetWorkspaceId=` returns
  `allowed`, `blockers` (`same_workspace`, `disconnected`, `already_in_target`,
  `same_account_in_target`, `in_flight`), `unpublishedPosts.count`, `memberships` and, for
  duplicates, `costNote`. The UI shows these in the confirm dialog.
- `POST /v1/accounts/:id/move {targetWorkspaceId}` and `POST /v1/accounts/:id/duplicate
{targetWorkspaceId}`: `409` with `code` from the list above when blocked, `400` for the same
  workspace, `404` for an unknown workspace or an account outside the current workspace.

**Data model (migration `010_account_workspaces.sql`, additive).** One platform account is still
exactly one `social_accounts` row (`UNIQUE(platform, external_id)` is unchanged).
`social_accounts.workspace_id` is its **home** workspace; each extra workspace is a row in
`account_workspaces(account_id, workspace_id, created_at, created_by)`. The view
`account_members(account_id, workspace_id, is_home)` unions both, and every workspace-scoped
account query (accounts list, scope guard for `/accounts/:id`, inbox, reply drafts, AI assist,
post targets, workspace counts) goes through it.

**Move** (from the current workspace S to T):

- What moves: the account's membership (home or link) changes from S to T. Everything keyed by the
  account goes with it: inbox items and reply drafts, account analytics snapshots, sync cursors
  (`sync_state`), budgets and usage, settings/meta, tokens (untouched, nothing to reconnect).
- What stays: posts belong to workspaces, so S keeps its posts. Unpublished posts in S that target
  the account drop that target (their queued `publish` jobs are cancelled). A post left with no
  target goes back to **Draft** (it was approved/scheduled/failed/missed). Published posts and
  their publications and post metrics stay in S intact; S's top-posts analytics are by post
  workspace, so they keep counting them.
- Blocked: T already has the account (or the same platform account by external id or handle), the
  account is disconnected, or a post targeting it in S is `publishing` or natively scheduled at the
  platform (`scheduled_remote`; cancel it on the Calendar first).

**Duplicate** (S also shares the account with T):

- Credentials are **not** copied. Both workspaces use the same row, so there is one access token
  and one refresh token. X OAuth 2.0 refresh tokens rotate on every refresh; with a single record
  a refresh from either workspace (or the background refresher) rotates it once for both, and
  reconnecting the account in either workspace updates the same row instead of conflicting.
- Inbox and analytics are **shared live, not copied**: a reply or “Done” in one workspace shows in
  both. Drafts, Kanban posts and schedules stay per workspace; each can target the account.
- **X cost:** the sync scheduler walks rows, not memberships, so a duplicated X account is
  synced once: no second set of pay-per-use reads and no change to the X spend cap. Posts
  published from either workspace are billed per post as usual. The duplicate dialog says this.
- Removing it from one workspace (`DELETE /v1/accounts/:id`, shown as **Remove from workspace**)
  only removes that membership: nothing is revoked and no token is deleted. If that workspace was
  the home, the oldest other member becomes home. Unpublished posts there drop the target (same
  rules as move). When only one workspace is left, Disconnect works as before (revoke + delete
  tokens; history kept).
- Deleting a workspace first drops its links and hands accounts homed there to their oldest
  other workspace (`handedOver` in the response), so their tokens, inbox and analytics survive.

## Posts in the inbox

Migration `005_inbox_posts.sql` is additive (`ADD COLUMN` + two indexes): `is_own`,
`comment_count`, `like_count`, `media_url` and `updated_at` on `inbox_items`. `type` gains the
value `post` (the column has no CHECK constraint, so no table rebuild). Existing items keep their
data and default to `is_own=0`; drafts and vault secrets are untouched
(`packages/core/test/inbox-posts-migration.test.js`).

- `services/inbox-store.js` writes sync results: comments, replies and mentions are insert-only;
  posts are upserted (text, counts, link, image refresh; status is kept).
- `GET /v1/inbox?type=all|post|comment|reply|mention|needs_reply&platform=&accountId=` lists items
  of the current workspace. Posts carry `thread_count` and `thread_needs_reply`.
- `GET /v1/inbox/counts` gives the chip counts; `GET /v1/inbox/:id/thread` returns
  `{ post, comments: [{ ...comment, replies: [...] }], count, needsReply, focusId }` for a post or
  any item in its thread (workspace-scoped like every `/inbox/:id` route).
- Reply drafts on your own post are refused (`400`); reply to a comment on it instead.
- The UI groups threads in `packages/web/src/lib/inbox-threads.js` (unit-tested).

## Instagram Login connector

- `packages/providers/src/instagram-login/` holds the connector (`oauth.js`, `guide.js`,
  `connector.js`). Its accounts use platform `instagram`, so the existing adapter
  (`meta/instagram.js`) does publishing, inbox, analytics and post listing; it switches to
  `graph.instagram.com` without `appsecret_proof` when `ac.connector.id === "instagram_login"`.
- Migration `006_account_connector.sql` adds a nullable `social_accounts.connector` (+ index).
  `NULL` means the platform's original connector (Meta for Facebook/Instagram, X for X), so
  existing rows and vault secrets are untouched
  (`packages/core/test/account-connector-migration.test.js`).
- Duplicates: `connections.upsertAccount` refuses (409) an account that a live account of another
  connector already holds, by platform + external id, then by username.
- Its developer app is stored under `developer_apps.platform = 'instagram'`.
- `packages/server/src/local-tls.js` makes a self-signed `localhost` certificate (no new
  dependencies; DER is built by hand and signed with `node:crypto`), keeps it in the vault under
  `local-tls:localhost:key|cert`, and runs the https listener on port + 1 that only redirects
  `/v1/oauth/instagram_login/callback` to the http callback. It starts when an https connector's app
  is configured (at startup or on Connect); failures are reported in the wizard, never fatal.
- `POST /v1/oauth/:connector/redirect-url {url}` finishes a login from a pasted redirected URL
  (path, port and host are checked; the state check is the same as the callback's).
- Token refresh: connectors may declare `refreshPolicy { minAgeMs, renewWithinMs }`. The scheduler
  tick queues one `refresh_tokens` job per hour when such accounts exist; it refreshes tokens with
  fewer than `renewWithinMs` left (30 days for Instagram Login) that are at least `minAgeMs` old.
  A refused refresh or an expired token sets `needs_reauth` ("Needs reconnect"); network and
  server errors set `error` and are retried next hour.
- Tests: `packages/providers/test/instagram-login.test.js`,
  `packages/server/test/instagram-login.test.js` (mocked HTTP; also the https listener).

## Approving and publish options

`posts.publish_mode` (migration 013) stores the post's publish option: `now` or `schedule`
(`null` = not chosen; a `scheduledAt` implies `schedule`). `POST /v1/posts/:id/approve` (owner
only) takes `{ "publish": "now" | "schedule" | "hold", "at"?: ISO }` and resolves the option in
this order: body `publish` → stored `publish_mode` → `scheduled_at` → otherwise
`400 publish_option_required`. It validates first, then approves and runs the option, and
returns the post with `action: "published" | "scheduled" | "approved"`.

- **Default:** schedule. With no time set the UI and API refuse to approve, so nothing publishes
  unless "Publish immediately on approval" was chosen explicitly. The UI always confirms first.
- A time less than 60 s ahead is `400 schedule_time_passed`; Facebook's native-scheduling window
  (10 min–30 days) is still enforced by the scheduler.
- `hold` (approve only, no publishing) is kept for scripts and tests; the UI doesn't offer it. A
  held or missed post can be approved again with a new option. Missed-post holding and the
  auto-publish window are unchanged.
- Agents (MCP/agent keys) can set `publishMode` and `scheduledAt` with `propose_post` /
  `update_draft` but can never call approve.

### Schedule jobs and the "Scheduled but never published" safety net

Each locally published target gets one `publish` job with idempotency key
`publish:<variantId>:<time>` (natively scheduled Facebook/YouTube targets get a `confirm_remote`
job, `confirm:<variantId>:<time>`). Rules (`scheduleJob` in `packages/jobs`):

- Scheduling reuses a live (queued/running) job with the same key and payload: never a duplicate.
- A cancelled, missed or failed job with that key is **revived** (queued, new `run_at`,
  attempts 0, error cleared). A `done` job is never revived; a key held by a done job or by a
  different job (a deleted variant whose row id was reused) moves on to `<key>#2`, `#3`, ...
- Cancelling jobs renames the key to `<key>:cancelled:<jobId>` (`CANCEL_JOB_SET`), so a
  cancelled job can't block a reschedule. Existing rows are not migrated; the revive rule covers
  them.
- Already published targets are skipped when a post is scheduled again.
- **Invariant:** `schedule()` only marks a post `scheduled` when every unpublished target has a
  live `publish` job or a native schedule. Otherwise it undoes what it queued (and best-effort
  cancels native schedules it just made), leaves the post `approved` and returns
  `409 schedule_incomplete` naming the targets and errors.
- **Safety net:** the worker loop runs a read-only check every 10 minutes
  (`services/schedule-watch.js`) and logs `[scheduler] post N is Scheduled for ... but will not
publish` for any Scheduled post with a target that has neither. It never publishes or changes
  data. Read-only API: `GET /v1/posts/scheduler-check` (`posts.read`) →
  `{ ok, stranded: [{ postId, scheduledAt, targets: [{ variantId, platform, account, status }] }] }`.

This used to fail when a scheduled post was unscheduled, edited and re-approved for the same time:
the re-inserted variant could reuse the newest row id, so the key matched its cancelled job, and
the old `enqueue` returned that cancelled job as if it were live. The post stayed Scheduled and
never published. Regression tests: `packages/server/test/scheduler-job-reuse.test.js`.

## Campaigns

Tables `campaigns` (per workspace: name, color, `starts_on`/`ends_on`, brief, `status`
active|archived) and `post_campaigns` (post ↔ campaign, 0..n per post), both added by migration
013 with `ON DELETE CASCADE`. Deleting a workspace deletes its campaigns; moving or duplicating an
account doesn't move posts, so campaign links are unaffected. Tagging never changes a post's
status or approval, and works for posts in any status.

- REST: `GET/POST /v1/campaigns`, `GET/PATCH /v1/campaigns/:id`, `POST /v1/campaigns/:id/archive`
  and `/unarchive`, `GET /v1/campaigns/:id/analytics`, `DELETE /v1/campaigns/:id` (owner only).
  Posts accept `campaignIds` on create/PATCH (a PATCH with only `campaignIds` retags any post) and
  `GET /v1/posts?campaignId=` filters. Trends `send` and engagement `queue` accept `campaignIds`.
- MCP: `list_campaigns`, `get_campaign` (`includeAnalytics`), `create_campaign`,
  `update_campaign`; `propose_post`, `update_draft`, `add_suggestion_to_kanban` and
  `queue_engagement_reply` accept `campaignIds`; `list_posts` accepts `campaignId`.
- Analytics add each publication's latest post-metric snapshot (views/impressions and
  engagements) per platform. A post in several campaigns counts fully in each.
- Audit actions: `campaign.create|update|archive|unarchive|delete`, `post.set_campaigns`.

## Analytics by user (who is responsible for publishing)

Analytics has two views: **Overview** (`#/analytics`) and **By user** (`#/analytics/users`, drill
into `#/analytics/users/:userId`). By user shows, per workspace and period, the posts each person
is responsible for and how they performed.

- **Responsible** = the user who last approved the post. Approve applies publish now or schedule,
  so for scheduled posts the approver is responsible, never the job runner (`system`). If no
  approver is recorded, whoever hit publish now / schedule. Re-approving a held post makes that
  approver responsible. Personal API/MCP tokens act as their user. Workspace agent keys can't
  approve, so they are never responsible; their drafts are credited to the installation owner as
  creator (`created_by_actor` keeps `agent:<name>`, `created_via` mcp/api).
- **Back to draft**: editing an approved post voids the approval and sends it back to draft; it
  then counts for nobody (Suggested/Draft/Pending posts are excluded). Re-approving credits
  whoever approves it then.
- **Attribution columns** on `posts` (migration `022_post_attribution.sql`, additive, nullable):
  `created_by_user_id`/`created_by_actor`/`created_via`, `approved_by_user_id`/`approved_by_actor`/`approved_at`/
  `approved_via`, `published_by_user_id`/`published_by_actor`/`published_via`/`publish_action`
  (`now`|`schedule`)/`publish_requested_at`, and `attribution_source` (`live` | `audit` |
  `unknown`). Channel (`dashboard` | `api` | `mcp`): requests with `X-Unified-Social-Actor: mcp`
  (stdio and HTTP MCP) are `mcp`; other personal-token and agent-key requests are `api`; sessions,
  paired devices and the PC's owner key are `dashboard` (`channelOf` in `server/src/index.js`).
- **Backfill** (in the migration, once): from `audit_events` (`post.create_draft`,
  `post.approve`, `post.schedule`, `post.publish_now`) with the user resolved from `user_id`
  (recorded since 014), else actor `user`/`device:N` = owner, else `user:<name>` (username or a
  deleted user's `former_username`); creator falls back to `posts.origin`; agent-key creators (`agent:*`) become the owner. Approval time falls back
  to the `approvals` row. Posts approved with no approve event are `unknown` and grouped as
  "Unknown". Backfilled channels can't tell MCP from REST for personal tokens (both `api`); agent
  `agent:mcp` is `mcp`. No other column is touched (`updated_at` included); `verifyData` is
  unchanged.
- **Period**: a post counts by its first publication time, else when publish now / schedule was
  applied, else its approval time. `days` 1–3650 (3650 = "All time" in the UI).
- **Figures** per user: `counts` (approved = all posts they're responsible for; published,
  scheduled, failed (incl. missed), held (approved, not published), cancelled, created (drafted in the
  period; agent-key drafts count for the owner)), `actions` now/schedule, `channels`,
  `platforms`, `totals` views/engagements/engRate, `topPosts`. Metrics use the same normalized
  post metrics as campaigns (`services/post-metrics.js`: latest synced lifetime count per
  publication); posts without synced metrics count in post totals with null views.
- **REST**: `GET /v1/analytics/users?days=` (every member + owner, zeros included, plus Unknown),
  `GET /v1/analytics/users/:userId?days=` (`unknown` allowed; 404 if the user has no role and no
  posts in this workspace). Capability `analytics.read` (every role incl. Viewer; agent keys too).
  Workspace scoping is the request workspace, so users only see workspaces they're assigned to.
- **MCP**: `get_user_analytics` (`days`, optional `userId`, `workspace`).

## Analytics sync times

`config.sync.analyticsTimes` (local `"HH:MM"` list) and `config.sync.timeZone` (IANA, default:
the owner `timezone`) set when `sync_metrics` runs. New installs default to `["07:00","18:00"]`
in `America/Chicago`; existing configs without `analyticsTimes` (or with `[]`/`null`) keep the old
`analyticsHours` slot (24 h, aligned to UTC midnight = 18:00 CST / 19:00 CDT). Change it in
`config.json` (restart) or `PATCH /v1/settings` with `{ sync: { analyticsTimes, timeZone } }`.

- The sync scheduler (every 60 s) queues one `sync_metrics` per account per slot, idempotency key
  `sync_metrics:<accountId>:<localDate>T<HH:MM>` (e.g. `sync_metrics:7:2026-12-01T07:00`).
- Only the **latest due** slot (today or yesterday, local) is queued: after downtime it catches up
  once, not once per missed slot.
- A slot is skipped when that account already had a `sync_metrics` job queued, running or done at
  or after the slot time (so switching from the old UTC-midnight slot at 18:00 CST adds no
  extra sync).
- DST-correct with `Intl` only (`packages/server/src/lib/zoned-slots.js`): 07:00 Central is 13:00
  UTC in winter and 12:00 UTC in summer. A time skipped by spring-forward runs at the same wall
  time after the jump; a repeated time (fall back) uses its first occurrence.
- Snapshots are upserted per `(target, metric, date)` (`ON CONFLICT ... DO UPDATE`), so a second
  run on the same date overwrites that date's value with the later one; charts keep one value per
  day.
- **X cost:** X metrics reads are billed but guarded to once per account per **UTC** day (skipped
  when today's `followers` and `recent_posts.impression_count` rows exist). The two Central times
  always share a UTC day (CST: 18:00 = 00:00 UTC next day, with the next 07:00 = 13:00 UTC; CDT:
  07:00 = 12:00 and 18:00 = 23:00 UTC), so only one of them bills: two runs a day do **not**
  double X spend. A billed run makes 2 requests per X account: `GET /2/users/{id}/tweets`
  (max 20 posts, $0.005 each, or $0.001 with Owned Reads) and `GET /2/users/me` ($0.01).
  In winter the X numbers refresh at 18:00, in summer at 07:00.

## Data dir

`UNIFIED_SOCIAL_HOME`, or `--data-dir`, or the OS default:

- macOS: `~/Library/Application Support/unified-social`
- Windows: `%APPDATA%\unified-social`
- Linux: `${XDG_DATA_HOME:-~/.local/share}/unified-social`

It contains `config.json` (0600; port, local API token, AI and integration settings),
`unified-social.db` (SQLite) and `vault.key` (0600; the AES-256-GCM master key for stored
secrets. This is a scaffold-level choice; it moves to the OS keychain in phase 1).

## Layout

```
packages/
  core/       data dir, config, SQLite (better-sqlite3) + SQL migrations, vault, audit
  jobs/       persistent job table + runner; missed posts are held by default
  providers/  adapter contract, HTTP client with error classes, connectors (OAuth) and adapters:
              x, facebook, instagram, linkedin, youtube, tiktok (real); reddit (stub);
              brightdata/ (Web Scraper API client for Trends and Influencers)
  ai/         optional AI (off by default): openai-, anthropic- and ollama-style endpoints
  server/     Fastify API on 127.0.0.1: token auth, Host/Origin checks, OpenAPI 3.1, static UI,
              optional LAN listener (network mode) and HTTP MCP at /v1/mcp
  web/        React (.jsx) + Vite UI, built from the approved mockups (plain CSS, no UI framework)
  mcp/        MCP server (official @modelcontextprotocol/sdk) over stdio and Streamable HTTP,
              calling the local API
  cli/        `unified-social` bin: start | token | mcp | verify-data | backup | owner-login | help
deploy/       build inputs: environments/*.env (local.env is the default), kubernetes/*.yaml
              templates, docker/Dockerfile (see LOCAL-DEBUGGING.md, DEPLOY-*.md)
build/        output of `npm run build` (gitignored): build/<env>/web and per-target files
docs/         this guide, SETUP-WIZARD.md, PLATFORM-NOTES.md, openapi.json
scripts/      build.js + deploy-config.js (npm run build), openapi.js (npm run openapi
              regenerates docs/openapi.json), snapshot-for-transfer.js, check-transfer.js
```

Rules: the UI and MCP only talk to `/v1` (so a future React Native client can reuse it). Only
`server` exposes HTTP, and it binds to loopback only (`localhost`, so both 127.0.0.1 and ::1,
falling back to 127.0.0.1), except the opt-in network-mode listener (docs/NETWORK.md). OAuth callbacks are served under `/v1` at `/v1/oauth/<connector>/callback`, authorized by their one-time state rather than a session. New tables are added as new files in
`packages/core/src/migrations/NNN_name.sql`; never edit an applied migration.

## Web UI

`packages/web` follows the mockups in the design review (`mock-app.html` plus six PNGs): the same
CSS tokens and components (`src/styles.css`, ported from the mock; app-only classes are under
"App additions"), icons (`src/lib/icons-data.js`) and layout. Screens: Unified Inbox, Analytics,
Trends, Influencers, Publishing (Board / Calendar / List, drag and drop, post editor), Setup,
Accounts, Workspaces, Settings and AI settings. The brand switcher in the top bar lists and
switches workspaces and creates new ones; every screen shows the current workspace only.

- **Real data only by default.** Screens read the local API; where data is missing they show an
  empty state that says what to do (connect an account, sync, add a topic, configure a source).
- **Example data mode** (Settings > Demo mode, off by default) shows the mock's sample brand and a
  yellow "Example data" badge in the top bar. Example content comes from
  `@unified-social/core/example-data`; the UI then renders only example data and keeps edits in an
  in-tab store (`src/state/demo-store.js`), so nothing is written to the API or mixed with real
  data. The server returns example Trends and Influencers only while `demoMode` is on.
- **AI** elements appear only when in-app AI is on; otherwise a note says AI can be driven via MCP.
- **Guardrails.** Drag and drop follows `src/lib/board.js`: approving, scheduling and publishing
  are explicit owner actions with a confirmation; nothing leaves Scheduled or Published by
  dragging. Editing a scheduled post unschedules it first (re-approve and schedule again).
- Render tests (`packages/web/test/*.test.jsx`) use jsdom and Testing Library with a mocked
  `fetch`.

## Tests

All tests run offline: `test-support/mock-http.js` builds a `fetch` on an undici `MockAgent` with
`disableNetConnect()`, so an unmocked request fails the test instead of reaching the network.
Adapters, connectors and services all take an injected `fetch`. `packages/server/test/openapi.test.js`
fails if `docs/openapi.json` is stale; run `npm run openapi` after changing route schemas.

## Windows

- npm scripts use only `node …` and npm commands. No `&&` chains of POSIX tools, `rm -rf`,
  env-var prefixes or shell globs (`packages/cli/test/portability.test.js` enforces this).
- Paths go through `path`, and data-dir resolution uses `path.win32` explicitly on Windows.
  `chmod` calls are guarded (`fsutil.js`) and skipped on win32. `.gitattributes` forces LF.

## Git workflow: one branch per feature

`main` should always pass `npm test`, `npm run lint` and `npm run build`. CI (GitHub Actions)
runs the test suite, lint and a gitleaks scan on every push and pull request.

1. Start from an up-to-date main: `git checkout main`
2. Create a branch: `git checkout -b feature/<short-name>` (or `fix/<name>`, `docs/<name>`)
3. Commit in small, logical steps with conventional messages: `feat(server): ...`,
   `fix(jobs): ...`, `docs: ...`, `chore: ...`
4. Before merging, run `npm test && npm run lint && npm run format:check`
5. Merge locally with a merge commit so the feature stays visible in history:
   ```bash
   git checkout main
   git merge --no-ff feature/<short-name> -m "Merge branch 'feature/<short-name>'"
   git branch -d feature/<short-name>   # optional
   ```
6. View history: `git log --oneline --graph --all`

Open a pull request instead of merging straight to `main`.

## What's stubbed

- Platform adapters: Reddit publishing still throws `NotImplementedError` (commercial access is
  pending). X, Facebook, Instagram, LinkedIn, YouTube and TikTok (inbox drafts + Display API
  analytics; TikTok Accounts API comments/insights when a Business app is connected) are real. LinkedIn has two
  connectors, `linkedin` and `linkedin_cma`, whose app lives in the `connector_apps` table from
  migration 009. Bright Data isn't a publishing adapter; it's a data source in
  `packages/providers/src/brightdata/`.
- Browser auth: the CLI passes the token in the URL fragment and the UI keeps it in
  `sessionStorage`. Phase 1 replaces this with a one-time code exchanged for an HttpOnly session
  cookie.
- Vault master key: stored in a 0600 file (moves to the OS keychain in phase 1).
- Agent keys live in `config.json` (one per workspace); the `agent_tokens` table is unused.
- Trends and Influencers: Instagram hashtag search, Instagram Business Discovery, X recent
  search/counts, X user lookup and Bright Data (TikTok, Reddit, LinkedIn, Facebook Pages) are
  real (mocked-HTTP tested, not yet tried live). X trends by location and personalized trends
  are not built. The native TikTok, LinkedIn and Facebook APIs have no influencer discovery;
  that only comes through Bright Data.
- Running as an OS service (launchd, systemd, Windows service, pm2) is later work.
