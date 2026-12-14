# Unified Social

A local-first, AI-agent-friendly social media manager. It runs as a local web app and background
service on your own computer: start it from the command line and the UI opens in your browser at
`http://127.0.0.1`. You bring your own platform developer keys; nothing runs in a vendor cloud.

- Plain JavaScript (ESM) on Node.js 22. No TypeScript.
- Local REST API (`/v1`) on 127.0.0.1 with token auth and an OpenAPI spec.
- MCP server over stdio so local AI agents (Claude Desktop, Cursor, etc.) can drive it, plus
  Streamable HTTP MCP at `/v1/mcp`.
- Optional **network mode** (off by default): use the UI and MCP from other devices on your LAN.
- Optional **internet mode** (off by default): sign-in and personal tokens behind your own HTTPS
  hostname.
- Optional in-app AI (off by default): OpenAI-, Anthropic- and Ollama-style endpoints.

**License:** [MIT](LICENSE). Copyright (c) 2026 Jock Reed.

## Status

v0.2. Treat this as early software you run yourself.

The setup wizard and connectors for **Facebook Pages**, **Instagram (Business/Creator)**, **X**,
**LinkedIn**, **YouTube** and **TikTok** (drafts to the TikTok inbox, plus optional Accounts API
comments and insights) are built and tested against mocked APIs. Some have also been used
against the live platforms; others have not. **Trends** and **Influencers** use Instagram and X
data (mocked-API tested), plus optional, paid **Bright Data** for TikTok, Reddit, LinkedIn and
Facebook Pages (off by default, also mocked-API tested). Publishing to Reddit is still stubbed.
See [docs/PLATFORM-NOTES.md](docs/PLATFORM-NOTES.md) for what is verified, assumed or still
open.

## Bring your own developer apps, and costs

Unified Social does not ship shared app credentials. For each platform you want to use, you
create a developer app in that platform's portal, register the redirect URI the setup wizard
shows, and paste your client id (and secret, where required) into Setup. Tokens are stored
encrypted in the local data dir, not in this repository.

Some platforms charge or cap usage:

- **X** is pay-per-use (for example post create, post reads and user reads). Unified Social
  estimates cost per call and blocks further X calls once a monthly cap is reached (default
  $5). Search is billed, so it stays off until you turn it on per topic.
- **Bright Data** (optional) is billed per record delivered. It is off by default, has its own
  monthly cap (default $5), a cost confirm, per-run limits and at most one refresh a day.
- **LinkedIn** has daily call budgets on the Development tier; inbox sync is slower by default
  until you have a higher tier.
- Instagram hashtag search is free but limited (30 unique hashtags per account per 7 days).
- In-app AI, if you enable it, is billed by your OpenAI, Anthropic or compatible provider.

Do not commit `config.json`, `vault.key`, the SQLite database, or `.env` files. An example
config (placeholders only) is in [docs/config.example.json](docs/config.example.json).

## Platform caveats

- **LinkedIn:** personal profile publishing uses LinkedIn's free self-serve products. Company
  Pages (publish, Inbox, replies, analytics) need LinkedIn to approve the Community Management
  API on a second developer app. Until that approval, Page features show as needing CMA
  approval.
- **Meta (Facebook and Instagram):** Development mode is enough for accounts that have a role on
  your app. Reaching other people's accounts, or Live mode, typically needs App Review /
  Advanced Access, and Instagram publishing may require Page Publishing Authorization.
  Instagram Login works with professional (Business or Creator) accounts only.
- **X:** pay-per-use, as above. Health checks do not make a billed call. Set a cap you can
  afford before you connect.
- **TikTok:** publishing sends a **draft** to the user's TikTok inbox; you finish and post in
  the TikTok app. Draft publishing uses Desktop Login Kit. Comments and official insights use a
  separate TikTok Accounts API app, which must be connected from a public HTTPS address
  (internet mode), not 127.0.0.1. TikTok's terms prohibit unauthorized scraping and building
  your own creator-discovery tool; the optional Bright Data TikTok switch is off by default and
  shows a warning because it may still conflict with those terms.
- **Reddit:** publishing is not implemented. Reddit's public API for commercial use generally
  requires a commercial agreement. Optional Bright Data collection of public Reddit posts is
  off by default and also restricted by Reddit's terms without permission.

These notes are a practical reading of each platform's docs and terms, not legal advice.

## Security model

- The app binds the main API to **loopback only** (`127.0.0.1`). It will not listen on other
  interfaces for the owner API.
- On first start it writes `config.json` (mode 0600) with generated `apiToken` and `agentToken`,
  and a `vault.key` (AES-256-GCM master key, mode 0600) used to encrypt platform tokens and
  other secrets at rest. Keep the data directory private.
- **Network mode** (LAN) is off by default. When you turn it on, a separate HTTPS listener
  (local CA, port 4780) serves only private-network devices. Browsers pair with a one-time code
  you approve on the PC; devices can be revoked. See [docs/NETWORK.md](docs/NETWORK.md).
- **Internet mode** is a further, explicit opt-in: a separate listener behind your own HTTPS
  proxy or tunnel, with Host/Origin checks, cookie sign-in or personal tokens, and no owner
  shortcuts. See [docs/SERVER.md](docs/SERVER.md).
- Agent (MCP) keys can read and draft, and can set a post's publish option, but they cannot
  approve, publish, send replies or delete campaigns.
- Approving, scheduling and publishing are explicit owner (or role-permitted) actions with a
  confirmation.

If you find a security issue, please do not open a public GitHub issue with exploit details.
Contact the maintainer privately first.

## What works

- **Setup wizard**: first-run flow, per-platform guides for creating your own developer app, the
  exact redirect URI to register, local OAuth callbacks, an account picker, health/refresh/
  disconnect, and AI settings with a test button. See [`docs/SETUP-WIZARD.md`](docs/SETUP-WIZARD.md).
- **Instagram with Instagram Login**: connect an Instagram Creator or Business account without a
  Facebook Page. Same features as the Facebook Login connector; its token is refreshed
  automatically, and the account shows "Needs reconnect" if that fails.
- **Publishing board**: drafts → approve. Each post has a publish option, **Publish immediately
  on approval** or **Schedule for <date/time>** (the default, prefilled from the agent's suggested
  time). Approving runs that option after a confirm that says exactly what will happen. A past or
  under-a-minute time is blocked. Facebook uses Meta's native scheduling (10 minutes to 30 days
  ahead); X, Instagram and others are published by the local job runner.
- **Campaigns**: group posts by launch or theme. A post can be in no campaign, one, or several.
- **Per-platform text and media uploads**: customize text per platform, upload images and videos
  with the file picker or drag and drop (from LAN devices too); agents use `upload_media`. See
  [`docs/MEDIA.md`](docs/MEDIA.md).
- **Inbox**: recent posts with comments and replies, Page visitor posts, and mentions, synced
  from Facebook, Instagram and X. Replies go out only after you approve them.
- **Analytics**: daily snapshots per account and per post. New installs sync at 07:00 and 18:00
  in `sync.timeZone` (default America/Chicago); you can change the times in settings.
- **Workspaces**: separate brands or clients, each with its own accounts, posts, inbox,
  analytics, topics, activity log and agent (MCP) key. Developer apps are shared.
- **Move or share accounts between workspaces** (owner only).
- **Multiple accounts per platform**.
- **Trends** and **Influencers**, including optional paid Bright Data (see costs and caveats
  above).
- **MCP**: agents can read and propose, set a post's publish option and time, and tag campaigns.
  They can't approve, publish, send or delete campaigns. Use stdio (`unified-social mcp`) or
  HTTP (`/v1/mcp`, with a workspace agent key).
- **Users & roles**: invite teammates as Viewer, Editor, Publisher or Admin per workspace.
  See [docs/USERS-AND-ROLES.md](docs/USERS-AND-ROLES.md).

API facts, sources and open questions: [`docs/PLATFORM-NOTES.md`](docs/PLATFORM-NOTES.md).
OpenAPI: [`docs/openapi.json`](docs/openapi.json), also served live at `/v1/openapi.json`.

## Deploy on a public URL

To run Unified Social on a server at `https://social.example.com` (Cloudflare Tunnel or a
Caddy/nginx reverse proxy), follow [`docs/DEPLOY-PUBLIC-URL.md`](docs/DEPLOY-PUBLIC-URL.md).
The server layout and cutover notes are in [`docs/SERVER.md`](docs/SERVER.md). For a dashboard
on S3/CloudFront with the API in Kubernetes behind a gateway, see
[`docs/DEPLOY-CISCO-DEVNET.md`](docs/DEPLOY-CISCO-DEVNET.md). Every build reads one file in
`deploy/environments/` and writes to `build/<env>/`.

## Run it

```bash
npm install
npm test
npm start   # builds the UI, starts the service on 127.0.0.1:4777 and opens your browser
```

Requires Node.js 22.12 or later. See [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md) for layout,
MCP setup, tests and the branch-per-feature workflow. Pull requests should pass `npm test`,
`npm run lint` and `npm run build`; CI also runs a gitleaks scan.
