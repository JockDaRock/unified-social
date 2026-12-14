# Local debugging: boot the complete service

This is the simplest local development topology. One Node.js process serves and runs everything on the same machine:

```text
http://127.0.0.1:4777/
├── React dashboard
├── /v1/* REST API
├── /v1/oauth/* provider callbacks
├── /v1/m/* signed public-media handler
├── /v1/mcp Streamable HTTP MCP
├── persistent job runner
└── sync scheduler

./.unified-social-debug/
├── config.json
├── unified-social.db
├── vault key and encrypted secrets
└── media/
```

This mode does not use Docker, Kubernetes, S3, CloudFront, the DevNet API gateway, internet mode, or either `UNIFIED_SOCIAL_TRUST_GATEWAY_*` option.

## Local and deployed builds use the same command

| Command                                          | Reads                                          | Builds                                                                          |
| ------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------- |
| `npm run build`                                  | `deploy/environments/local.env`                | `build/local/web`, same-origin `/v1`, served at `/` by `npm run serve`          |
| `npm run build -- deploy/environments/<env>.env` | that file (`UNIFIED_SOCIAL_TARGET` picks mode) | `build/<env>/`: `web/` plus `kubernetes/` or a single-host `unified-social.env` |

Locally, leave `UNIFIED_SOCIAL_INTERNET_URL` and `UNIFIED_SOCIAL_UI_URL` unset. The build ignores any `VITE_BASE_PATH` or `VITE_API_BASE_URL` left in your shell, so a local build can never point at staging. To rehearse internet mode on this machine, see [DEPLOY-PUBLIC-URL.md](DEPLOY-PUBLIC-URL.md); for staging/production, see [DEPLOY-CISCO-DEVNET.md](DEPLOY-CISCO-DEVNET.md).

## Prerequisites

- Node.js 24 recommended (`.nvmrc`), minimum 22.12
- npm 10+
- A browser

From the repository root:

```sh
nvm use
npm ci
```

## Start everything

Build the dashboard:

```sh
npm run build
```

Start the API, built dashboard, HTTP MCP endpoint, job runner and sync scheduler with an isolated development data directory:

```sh
node packages/cli/bin/unified-social.js start \
  --data-dir ./.unified-social-debug \
  --no-open \
  --verbose
```

Expected output includes:

```text
Unified Social is running at http://127.0.0.1:4777
Data dir: .../.unified-social-debug
Health:   http://127.0.0.1:4777/v1/health
Job runner and sync scheduler started.
```

Keep this terminal running.

## Open the dashboard as the local owner

In a second terminal, print the local owner URL from the same data directory:

```sh
node packages/cli/bin/unified-social.js token \
  --url \
  --data-dir ./.unified-social-debug
```

Open the printed URL. It has this form:

```text
http://127.0.0.1:4777/#token=<local-owner-token>
```

The token is in the URL fragment and is not sent in the browser's HTTP request. Treat it as a secret and do not paste it into logs, issues or screenshots.

For password-based sign-in testing, initialize or reset the local owner account:

```sh
node packages/cli/bin/unified-social.js owner-login \
  --username owner \
  --data-dir ./.unified-social-debug
```

Then use:

```text
http://127.0.0.1:4777/#/signin
```

## Smoke tests

Health:

```sh
curl -i http://127.0.0.1:4777/v1/health
```

Expected status: `200`.

OpenAPI document:

```sh
curl -i http://127.0.0.1:4777/v1/openapi.json
```

Dashboard document:

```sh
curl -i http://127.0.0.1:4777/
```

Expected content type: `text/html`.

HTTP MCP route:

```sh
curl -i http://127.0.0.1:4777/v1/mcp
```

Expected status: `405 Method Not Allowed` with `Allow: POST`. This confirms that the MCP route is registered; real MCP requests use authenticated JSON-RPC `POST` requests.

## MCP debugging

### Stdio MCP

With the local service running, start the stdio MCP server against the same data directory:

```sh
node packages/cli/bin/unified-social.js mcp \
  --data-dir ./.unified-social-debug
```

For one workspace only:

```sh
node packages/cli/bin/unified-social.js mcp \
  --workspace 1 \
  --data-dir ./.unified-social-debug
```

### Streamable HTTP MCP

The endpoint is:

```text
http://127.0.0.1:4777/v1/mcp
```

It accepts `POST` only and requires either a personal token or a workspace agent key:

```text
Authorization: Bearer <token>
```

Personal tokens are created under the avatar menu (top right) → **My tokens**. Workspace agent keys are managed in **Network access → Agent keys**.

## OAuth debugging

The setup page displays local callback URLs such as:

```text
http://localhost:4777/v1/oauth/linkedin/callback
http://127.0.0.1:4777/v1/oauth/x/callback
```

Register the exact callback shown for that connector in its developer portal. Start OAuth from the local dashboard so the generated one-time state and callback address match.

The browser and Unified Social must run on the same machine: after provider approval, `localhost` refers to the machine running the browser.

Some connectors have additional constraints:

- Instagram Login uses a local HTTPS callback listener, normally on port `4778`; the browser may show a one-time self-signed-certificate warning.
- TikTok desktop OAuth is loopback-only.
- Public-only provider flows cannot be fully tested with this local-only topology; use the Cisco deployment or another public HTTPS address.
- Signed public media for platforms such as Instagram is unavailable without an internet-mode public URL.

## Frontend hot reload

Use this only when changing React code. First build once and run the backend in terminal 1:

```sh
npm run build
node packages/cli/bin/unified-social.js start \
  --data-dir ./.unified-social-debug \
  --no-open
```

Run Vite in terminal 2. Unlike `npm run build`, the Vite dev server does read `VITE_BASE_PATH` and `VITE_API_BASE_URL` from your shell, so make sure neither is set:

```sh
npm run dev:web
```

Print the token from terminal 3:

```sh
node packages/cli/bin/unified-social.js token \
  --data-dir ./.unified-social-debug
```

Open:

```text
http://127.0.0.1:5173/#token=<token>
```

Vite serves the React source with hot reload and proxies `/v1` to `http://127.0.0.1:4777`. OAuth callbacks still return to the backend listener; after callback completion, use the local dashboard URL shown by the flow.

## Safe mode without outbound effects

If the task should not publish, synchronize or call external providers, start standby mode:

```sh
node packages/cli/bin/unified-social.js start \
  --data-dir ./.unified-social-debug \
  --no-open \
  --standby
```

Standby mode does not start the job runner or sync scheduler and blocks outbound HTTP. It is safer for UI/API debugging, but it does not boot the complete production behavior.

## Stop, restart and reset

Stop the process with `Ctrl-C`. The CLI closes the server and database cleanly.

Restart with the same command and data directory to retain accounts, config, OAuth apps, posts and media.

To reset the isolated local installation, stop the process and delete only:

```text
./.unified-social-debug/
```

Verify the path before deleting it. Never delete a production or shared data directory.

## Troubleshooting

### Port 4777 is in use

Use a different port consistently:

```sh
node packages/cli/bin/unified-social.js start \
  --port 4877 \
  --data-dir ./.unified-social-debug \
  --no-open
```

The current `token --url` command reads the saved config port, so for a one-run port override manually open:

```text
http://127.0.0.1:4877/#token=<token>
```

### The page has production asset or API URLs

The dashboard in `build/local/web` was produced by an older build command. Rebuild with plain `npm run build` (it ignores `VITE_*` shell variables) and restart:

```sh
npm run build
```

### The UI says accounts are invite-only

Use the owner token URL, or initialize the local owner's password with `owner-login`. There is no public sign-up.

### OAuth says the redirect URI does not match

Register the exact local URI shown in the connector setup panel, including `/v1`, host, port and trailing-slash behavior.
