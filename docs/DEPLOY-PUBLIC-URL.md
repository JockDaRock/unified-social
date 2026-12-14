# Deploy Unified Social on a public HTTPS URL

This is a step-by-step procedure for a new Ubuntu or Debian server, from a blank machine to
Unified Social at `https://social.example.com`. Replace that hostname, `user@your-server`, and
the paths below with your own. Every port, environment variable, CLI command, config key and
file path here comes from the application code or from the docs listed at the end.

A shorter layout and cutover notes live in [`SERVER.md`](SERVER.md). Internet-mode behaviour
is defined in [`NETWORK.md`](NETWORK.md#internet-mode-advanced-opt-in).

## 1. Prerequisites

1. A Linux server you can SSH into (Ubuntu or Debian are fine).
2. A hostname you control, for example `social.example.com`, with DNS you can point either at
   Cloudflare (Option A) or at this server (Option B).
3. A **Cloudflare** account (Option A, a tunnel) **or** a reverse proxy that can terminate
   HTTPS, such as Caddy or nginx (Option B).
4. **Node.js 22.12 or later** (`package.json` `engines.node`). The repo’s `.nvmrc` is `24`.
   Install Node before the clone step; this guide does not prescribe a particular Node
   installer.

You will also need developer apps on each social platform you want to connect. That can wait
until section 11.

## 2. Dedicated system user and directories

The layout matches [`SERVER.md`](SERVER.md):

| What     | Where                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------ |
| App user | `unified` (system user, no login shell, home `/opt/unified-social`)                              |
| Code     | `/opt/unified-social/app`                                                                        |
| Data dir | `/var/lib/unified-social` (mode 0700): `unified-social.db`, `config.json`, `vault.key`, `media/` |

On the server, as root:

```bash
useradd --system --home-dir /opt/unified-social --create-home --shell /usr/sbin/nologin unified
install -d -o unified -g unified -m 0755 /opt/unified-social/app
install -d -o unified -g unified -m 0700 /var/lib/unified-social
```

`UNIFIED_SOCIAL_HOME` (see `packages/core/src/paths.js`) overrides the default data dir, which
on Linux would otherwise be `~/.local/share/unified-social`. The rest of this guide always
sets `UNIFIED_SOCIAL_HOME=/var/lib/unified-social`.

## 3. Clone, install and build

Clone this project's public GitHub repository (the one that contains this file):

```bash
sudo -u unified git clone https://github.com/<your-account>/unified-social.git /opt/unified-social/app
cd /opt/unified-social/app
sudo -u unified env HOME=/opt/unified-social npm ci --no-audit --no-fund
sudo -u unified env HOME=/opt/unified-social npm run build
```

`npm run build` writes the web UI to `build/local/web`. The CLI serves that directory
(`UNIFIED_SOCIAL_WEB_DIR` can override it; the default is `build/local/web` at the repository
root). `HOME=/opt/unified-social` keeps npm’s cache out of `/root`, as in
[`SERVER.md`](SERVER.md).

The command you will run from here on is:

```bash
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node /opt/unified-social/app/packages/cli/bin/unified-social.js <command>
```

(`packages/cli/bin/unified-social.js` is the `unified-social` binary.)

## 4. Data dir and config

Do **not** copy [`docs/config.example.json`](config.example.json) over a live `config.json`.
The example uses placeholders so you can see the shape of the file. The first start (or the
first `owner-login`) creates a real `config.json` in the data dir, mode 0600, with generated
`apiToken` and `agentToken` (`packages/core/src/config.js`).

After the first start you should see:

- `/var/lib/unified-social/config.json`
- `/var/lib/unified-social/unified-social.db`
- `/var/lib/unified-social/vault.key` (AES-256-GCM master key for stored secrets)
- `/var/lib/unified-social/media/` (created when you upload media)

The host in config is always forced to `127.0.0.1`. The three listeners (all loopback) are:

| Port     | Role                                                                                                                                                                       | Expose on the internet?                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **4777** | “PC” / local listener (`DEFAULT_PORT`). Owner token, loopback OAuth, PC-only routes. Refuses requests that carry proxy headers (`Cf-Connecting-IP`, `X-Forwarded-For`, …). | **Never.** Reach it only over SSH, or with `ssh -L 4777:127.0.0.1:4777 user@your-server`. |
| **4781** | Internet-mode listener (`config.internet.port`, bind `127.0.0.1`). Sign-in and personal tokens only.                                                                       | This is the **only** port your tunnel or reverse proxy should forward to.                 |
| **4778** | Loopback HTTPS helper for Instagram Login’s `https://localhost:4778` redirect.                                                                                             | No.                                                                                       |
| **4780** | LAN / network mode. Off unless you turn it on. This guide uses `--no-lan`.                                                                                                 | No.                                                                                       |

## 5. First run and owner sign-in

The owner account is created automatically (username `owner`, display name `Owner`, no
password) by migration `014_users_roles.sql`. The owner token works on port 4777 without a
password, but **internet mode only accepts a username and password** (or a personal token).
Set the password on the server, typed at a hidden prompt (at least 10 characters):

```bash
cd /opt/unified-social/app
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node packages/cli/bin/unified-social.js owner-login
```

Optional flags (from `unified-social help` and [`USERS-AND-ROLES.md`](USERS-AND-ROLES.md)):

```bash
# also rename the sign-in username
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node packages/cli/bin/unified-social.js owner-login --username alex

# non-interactive (password on stdin, not echoed back)
echo 'your-owner-password' | sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node packages/cli/bin/unified-social.js owner-login --password-stdin
```

`owner-login` also clears a lockout. `--unlock-only` clears a lockout without changing the
password. This command needs access to the data dir; run it on the server (or the PC), not
through the public URL.

You can confirm the local listener later with:

```bash
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node /opt/unified-social/app/packages/cli/bin/unified-social.js token --url
```

That prints a `http://127.0.0.1:4777/#token=…` owner link. Use it only over an SSH tunnel to
port 4777. Do not put that link on the internet; the internet listener refuses the owner token.

## 6. Enable internet mode

Internet mode is off until you turn it on. It is a **third listener**, default
`127.0.0.1:4781`. It requires:

- an `https://` public URL without credentials, a query or a fragment. On a single host use the
  site root, for example `https://social.example.com`, because the dashboard is served at `/`
- HTTPS, either from a trusted reverse proxy / tunnel or from `tlsCertFile` + `tlsKeyFile`
- if you are not using certificate files, a non-empty `trustedProxies` list so
  `X-Forwarded-Proto: https` from the proxy is trusted (the default is `127.0.0.1` and `::1`,
  which is correct when cloudflared, Caddy or nginx runs on the same machine)
- Host and Origin must match `publicUrl`

The recommended way on a server is the environment variable
`UNIFIED_SOCIAL_INTERNET_URL=https://social.example.com`. `applyInternetEnv` (in
`packages/server/src/standby.js`) turns internet mode **on for that process**, sets
`publicUrl` to that URL (a path prefix such as `https://api.example.com/v1/unified-social` is
kept, for gateways that route by path), and does not depend on a `config.json` copied from
another machine. Optional: `UNIFIED_SOCIAL_INTERNET_PORT` overrides the listen port (still
1024–65535, and not 4777 or 4780); `UNIFIED_SOCIAL_UI_URL` sets a separately hosted dashboard
(see [`DEPLOY-CISCO-DEVNET.md`](DEPLOY-CISCO-DEVNET.md)).

You can instead set `config.internet` (see [`config.example.json`](config.example.json)) or,
from the local listener only, `PUT /v1/network/internet` / Manage → Network access → Internet
access. Those last two are PC-only (`403` on the internet listener).

What internet mode **accepts**: signed-in users (password + `__Host-` Secure, SameSite=Strict
session cookie, plus `X-CSRF-Token` on cookie writes) and personal tokens (`Authorization: Bearer usp_…`).

What it **refuses**: the owner token, paired LAN devices, pairing codes, the LAN certificate,
agent keys (unless you set `allowAgentKeys: true`, which is warned against), and PC-only
routes such as password-reset links.

## 7. systemd unit

Create `/etc/systemd/system/unified-social.service` (this example follows the layout and flags
in [`SERVER.md`](SERVER.md) and the CLI in `packages/cli/src/main.js`). Replace the `node`
path with the output of `command -v node` if it is not `/usr/bin/node`.

```ini
[Unit]
Description=Unified Social
After=network.target

[Service]
Type=simple
User=unified
Group=unified
WorkingDirectory=/opt/unified-social/app
Environment=HOME=/opt/unified-social
Environment=UNIFIED_SOCIAL_HOME=/var/lib/unified-social
Environment=UNIFIED_SOCIAL_INTERNET_URL=https://social.example.com
ExecStart=/usr/bin/node /opt/unified-social/app/packages/cli/bin/unified-social.js start --no-open --no-lan
Restart=always
# The job runner and sync scheduler start unless UNIFIED_SOCIAL_STANDBY=1 or --standby.

[Install]
WantedBy=multi-user.target
```

`--no-open` skips opening a browser. `--no-lan` keeps the LAN listener off.

Alternatively, keep the server's settings in an environment file in the repository checkout,
like every other build target. Create `deploy/environments/production.env` (gitignored):

```sh
UNIFIED_SOCIAL_TARGET=single-host
UNIFIED_SOCIAL_INTERNET_URL=https://social.example.com
```

Optional lines: `UNIFIED_SOCIAL_TRUSTED_PROXIES` (default `127.0.0.1,::1`, right when the proxy
or tunnel runs on this machine). `UNIFIED_SOCIAL_UI_URL` is rejected for this target; the server
serves the dashboard itself.

Run `npm run build -- deploy/environments/production.env` **on the server, in
`/opt/unified-social/app`** instead of the plain `npm run build` in section 3. It writes
`build/production/web` and `build/production/unified-social.env`, which sets
`UNIFIED_SOCIAL_INTERNET_URL`, `UNIFIED_SOCIAL_TRUSTED_PROXIES` and `UNIFIED_SOCIAL_WEB_DIR`
(an absolute path to `build/production/web`, so don't build on another machine and copy it).
Replace the `UNIFIED_SOCIAL_INTERNET_URL` line in the unit with:

```ini
EnvironmentFile=/opt/unified-social/app/build/production/unified-social.env
```

```bash
systemctl daemon-reload
systemctl enable --now unified-social
journalctl -u unified-social -n 50 -o cat
```

You should see the local URL `http://127.0.0.1:4777`, the data dir, `/v1/health`, “Job runner
and sync scheduler started.”, and a line:

```
Internet mode (UNIFIED_SOCIAL_INTERNET_URL): https://social.example.com -> 127.0.0.1:4781 (listening)
```

If that line shows a problem instead of `listening`, fix the URL or proxies before you expose
anything. `GET /v1/health` on port 4777 includes `"standby": false` when the runner is up.

Only one copy of Unified Social should run **without** standby (it owns the schedule). See
[`SERVER.md`](SERVER.md#standby) if another machine already publishes.

## 8. Option A: Cloudflare Tunnel

Point the tunnel at **`http://127.0.0.1:4781` only. Never 4777.** A tunnel aimed at 4777 is
refused (the local listener rejects proxy headers) and must not be used as a back door to the
owner token.

1. In the Cloudflare Zero Trust dashboard, create a **remotely managed** tunnel.
2. Add a public hostname: `social.example.com` → `http://127.0.0.1:4781`. A catch-all
   `http_status:404` for anything else is a good idea ([`SERVER.md`](SERVER.md)).
3. On the server, install the connector with the token Cloudflare gives you (keep the token in
   the tunnel’s systemd unit; never commit it):

   ```bash
   cloudflared service install <token>
   ```

4. Confirm DNS for `social.example.com` is the proxied CNAME Cloudflare shows for the tunnel.

### Optional: Cloudflare Access

Access (for example an email one-time PIN) is a second login in front of Unified Social. There
is no built-in TOTP yet, so this is recommended if you can use it ([`NETWORK.md`](NETWORK.md)).

If you turn Access on, add **bypasses** for:

- `/v1/oauth/*/callback` — platform OAuth must be able to return to your `publicUrl`
- `/v1/m/*` — public media links. Instagram’s servers download uploaded images (and some videos)
  from here during publish. Each link is signed, expires within hours, and is revoked once
  Instagram has the file. See [`MEDIA.md`](MEDIA.md#public-media-links-instagram).

Also: keep Bot Fight / WAF rules from challenging `/v1/m/*` (Meta’s fetcher cannot solve
challenges), and do not add cache rules for it (responses are `Cache-Control: private, no-store`).

## 9. Option B: Caddy or nginx with TLS

The documented mapping ([`NETWORK.md`](NETWORK.md)) is:

- `https://social.example.com` → `http://127.0.0.1:4781`
- send `X-Forwarded-Proto: https`
- if the proxy runs on **this** machine, leave `trustedProxies` as `127.0.0.1` and `::1`
- if the proxy runs on **another** machine, put that proxy’s IP in `trustedProxies` and set
  `bindHost` so only the proxy can reach port 4781
- never proxy to 4777

DNS for `social.example.com` should point at this server. Open ports 80 and 443 (section 10).

**Caddy** terminates TLS automatically for the hostname. A minimal site block that implements
the mapping above:

```caddy
social.example.com {
  reverse_proxy 127.0.0.1:4781
}
```

**nginx** should set the Host and forwarded proto, then proxy to 4781 (your server block also
needs a certificate, for example from Let’s Encrypt):

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_pass http://127.0.0.1:4781;
```

**Direct HTTPS** (no proxy): set `config.internet.tlsCertFile` and `tlsKeyFile` and forward the
router to port 4781. This guide assumes a proxy or tunnel instead.

## 10. Firewall

The app itself listens only on loopback. Your firewall should not expose 4777, 4778, 4780 or 4781.

- **Option A (tunnel):** allow SSH (and any admin ports you need). You do not need 80 or 443
  on this host.
- **Option B (Caddy / nginx):** allow SSH, 80 and 443.

Example with `ufw` (adjust to your policy):

```bash
# Option A
ufw allow OpenSSH
ufw enable

# Option B: also
ufw allow 80/tcp
ufw allow 443/tcp
```

## 11. Verify

From your laptop:

```bash
# Health: should be "status":"ok", "via":"internet", "standby":false
curl -sS https://social.example.com/v1/health

# MCP without a token: POST should be 401. (GET /v1/mcp is 405; the endpoint is POST-only.)
curl -sS -o /dev/null -w "%{http_code}\n" -X POST -H "content-type: application/json" -d "{}" \
  https://social.example.com/v1/mcp
```

Open `https://social.example.com` in a browser. You should see the sign-in page. Sign in as
the owner (username `owner` unless you passed `--username`). If Access is on, complete that
prompt first.

On the server you can also check the local listener (do not publish this port):

```bash
curl -sS http://127.0.0.1:4777/v1/health   # "via":"local"
systemctl status unified-social
journalctl -u unified-social -n 50 -o cat
```

## 12. Platform developer apps and callback URLs

Create your own apps in each platform’s developer portal (Unified Social does not ship shared
credentials). Setup shows the exact redirect URI to register; once internet mode is on it
shows the **public** URI under the loopback one. Register **both** if you will sometimes
connect from the SSH-tunneled local UI.

The public form is `https://social.example.com` + the connector’s callback path
(`publicRedirectUriFor` in `packages/server/src/services/index.js`). Connecting accounts from
the public URL is **owner-only**.

| Connector                                            | Loopback URI (port 4777, or 4778 for Instagram Login)                                                                 | Public URI (internet mode)                                                                                                                                                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X                                                    | `http://127.0.0.1:4777/v1/oauth/x/callback`                                                                           | `https://social.example.com/v1/oauth/x/callback`                                                                                                                                                                                    |
| Meta (Facebook Login / Instagram via a Page)         | `http://localhost:4777/v1/oauth/meta/callback` (127.0.0.1 is also allowed)                                            | `https://social.example.com/v1/oauth/meta/callback`                                                                                                                                                                                 |
| Instagram Login                                      | `https://localhost:4778/v1/oauth/instagram_login/callback`                                                            | `https://social.example.com/v1/oauth/instagram_login/callback`                                                                                                                                                                      |
| YouTube                                              | `http://127.0.0.1:4777/v1/oauth/youtube/callback` (optional alias: `http://localhost:4777/v1/oauth/youtube/callback`) | `https://social.example.com/v1/oauth/youtube/callback`                                                                                                                                                                              |
| LinkedIn (personal)                                  | `http://localhost:4777/v1/oauth/linkedin/callback`                                                                    | `https://social.example.com/v1/oauth/linkedin/callback`                                                                                                                                                                             |
| LinkedIn Pages (Community Management API)            | `http://localhost:4777/v1/oauth/linkedin_cma/callback`                                                                | `https://social.example.com/v1/oauth/linkedin_cma/callback`                                                                                                                                                                         |
| TikTok Accounts API (comments and official insights) | not used — this connector is **public HTTPS only**                                                                    | `https://social.example.com/v1/oauth/tiktok_business/callback/` (trailing slash required)                                                                                                                                           |
| TikTok Login Kit (draft publishing)                  | `http://127.0.0.1:4777/v1/oauth/tiktok/callback` **only**                                                             | **None.** Desktop Login Kit does not accept a public HTTPS redirect (`redirect.publicOk: false`). Connect it through an SSH tunnel to port 4777 (open `http://127.0.0.1:4777` after `ssh -L 4777:127.0.0.1:4777 user@your-server`). |

**Public media:** `GET`/`HEAD https://social.example.com/v1/m/<linkId>.<expiry>.<signature>/<name>`
is served **only** by the internet listener, with no sign-in, so Instagram can fetch uploads at
publish time. See [`MEDIA.md`](MEDIA.md#public-media-links-instagram) and the Access bypass in
section 8. Local and LAN listeners return 404 for `/v1/m/…`.

Platform caveats (approval, billing, drafts) are in the [README](../README.md#platform-caveats)
and [`PLATFORM-NOTES.md`](PLATFORM-NOTES.md). Per-platform setup guides:
[`SETUP-WIZARD.md`](SETUP-WIZARD.md), [`TIKTOK.md`](TIKTOK.md), [`YOUTUBE.md`](YOUTUBE.md).

## 13. Personal tokens and MCP over the public URL

On the internet listener, **agent keys are refused by default**. Use a **personal token**.

1. Sign in at `https://social.example.com`.
2. Open **Manage → My tokens**. Name the token, pick a scope preset (everything your role
   allows, drafting, analytics, or read-only), optionally limit it to workspaces, and set an
   expiry. The `usp_…` secret is shown **once**.
3. Call the API or MCP with `Authorization: Bearer usp_…`. If the token can act in more than
   one workspace, MCP tool hints also send `X-Unified-Social-Workspace: <id>` (otherwise the
   oldest workspace is used).

A token’s effective access is `scopes ∩ your current role` on every request. Prefer short
expiries and narrow scopes. Revoke stops it at once.

`POST https://social.example.com/v1/mcp` is Streamable HTTP MCP. The mcp-remote pattern is the
same as in [`NETWORK.md`](NETWORK.md#client-configs), but with the public URL and a personal
token (no local CA):

```json
{
  "mcpServers": {
    "unified-social": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote@0.15.2",
        "https://social.example.com/v1/mcp",
        "--header",
        "Authorization:${AUTH_HEADER}"
      ],
      "env": {
        "AUTH_HEADER": "Bearer usp_your_personal_token"
      }
    }
  }
}
```

Do not turn on `allowAgentKeys` unless you understand the warning on the Internet access page.

## 14. Inviting users, and password-reset links

There is no public sign-up. Invite people from **Manage → Users & roles → Invite someone**
(role per workspace; default link lifetime 3 days). Send the link privately. They set a
username and password (at least 10 characters) at
`https://social.example.com/#/invite/<code>` and are signed in. If you created the invite
while using the local UI on port 4777, the printed URL uses `http://127.0.0.1:4777`; rewrite
the origin to `https://social.example.com` before you send it. Invites created while signed in
on the public URL already use `publicUrl`.

**Password-reset links are local-only today.** `POST /v1/users/:userId/password-reset` is
owner-only and flagged `localOnly`: the internet listener returns `403`. The owner generates
one on the server, against the loopback port, with the owner token from `config.json`.

```bash
# SSH to the server, then:
sudo -u unified python3 - <<'PY'
import json, urllib.request
cfg = json.load(open("/var/lib/unified-social/config.json"))
# Replace 4 with the user's id (Manage → Users & roles).
req = urllib.request.Request(
    "http://127.0.0.1:4777/v1/users/4/password-reset",
    method="POST",
    headers={
        "Host": "127.0.0.1:4777",
        "Origin": "http://127.0.0.1:4777",
        "Authorization": "Bearer " + cfg["apiToken"],
        "Accept": "application/json",
    },
)
with urllib.request.urlopen(req) as res:
    body = json.load(res)
# The JSON url uses the local base. Rewrite it for the teammate:
print("https://social.example.com/#/invite/" + body["code"])
print("expiresAt", body["expiresAt"])
PY
```

Send that `https://social.example.com/#/invite/…` URL privately. It is **one-time**, valid
**24 hours**. The person’s **old password keeps working until the link is used**. Do not log
or commit the code. You can also create the link from the local UI (SSH tunnel to 4777, then
Users & roles) and rewrite the URL the same way. The accept page and
`GET`/`POST /v1/auth/invites/:code` are public on the internet listener, so a remote user can
open the rewritten link and set a new password.

A built-in “forgot password” flow on the public sign-in page is not in this version.

## 15. Backups

Back up all four of these together; a database without `vault.key` cannot decrypt stored
tokens:

- `unified-social.db` — the SQLite database
- `vault.key` — vault master key
- `config.json` — tokens, internet settings, spend caps, and so on
- `media/` — uploaded files

On-demand consistent database copy (`better-sqlite3` `.backup()`, next to the database):

```bash
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node /opt/unified-social/app/packages/cli/bin/unified-social.js backup
```

That writes `/var/lib/unified-social/unified-social.backup-<timestamp>-manual.db`. You still
need to copy `vault.key`, `config.json` and `media/` yourself.

Before a start that will apply migrations, the process takes
`unified-social.backup-<timestamp>-pre-migrate.db` automatically and logs the path.

Read-only check (counts and checksums). Run it before and after an upgrade and compare:

```bash
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node /opt/unified-social/app/packages/cli/bin/unified-social.js verify-data
```

## 16. Updating

```bash
cd /opt/unified-social/app
sudo -u unified git pull --ff-only
sudo -u unified env HOME=/opt/unified-social npm ci --no-audit --no-fund
sudo -u unified env HOME=/opt/unified-social npm run build
systemctl restart unified-social
```

If the unit uses the `EnvironmentFile` from section 7, rebuild that environment instead:
`npm run build -- deploy/environments/production.env`.

`start` backs up the database first if a migration is pending. Then confirm
`curl -sS https://social.example.com/v1/health` and the journal.

If you deploy from a git bundle instead of `git pull` from a remote, see
[`SERVER.md`](SERVER.md#updating-the-code).

## 17. Troubleshooting

| Symptom                                                   | What to check                                                                                                                                                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Journal has no “Internet mode … (listening)” line         | `UNIFIED_SOCIAL_INTERNET_URL` is missing or not `https://…`. The URL is applied in memory from the environment.                                                                                         |
| `internet_not_configured` / `https_required`              | `publicUrl` is not a valid https origin, or the proxy is not sending `X-Forwarded-Proto: https` from an address in `trustedProxies`.                                                                    |
| `forbidden_host` / `forbidden_origin`                     | The request Host or Origin does not match `https://social.example.com`.                                                                                                                                 |
| `proxied_to_local_port` on 4777                           | The tunnel or proxy is pointed at 4777. Move it to **4781**.                                                                                                                                            |
| Sign-in page never appears                                | Tunnel/proxy target, DNS, firewall (Option B), or Cloudflare Access without a path to `/`.                                                                                                              |
| Owner password is rejected                                | `owner-login` has not been run against this data dir, or you are hitting a 15-minute lockout (5 failures) or address lockout (10 failures / 15 minutes). Use `owner-login --unlock-only` on the server. |
| `403` creating a password-reset link from the public site | Expected: that route is local-only. Use SSH and port 4777 (section 14).                                                                                                                                 |
| TikTok Login Kit “public redirect required” or `pc_only`  | Connect Desktop Login Kit through the SSH tunnel to 4777. TikTok Accounts API must be connected from `https://social.example.com`.                                                                      |
| MCP `401` with an agent key                               | On the internet listener, use a personal `usp_…` token unless you deliberately set `allowAgentKeys`.                                                                                                    |
| Instagram publish cannot fetch the image                  | Internet mode must be on with an https `publicUrl`, and `/v1/m/*` must be reachable without Access/WAF challenges or caching.                                                                           |
| Two servers both publishing                               | Only one process should run without standby. Set `UNIFIED_SOCIAL_STANDBY=1` (or `start --standby`) on the other.                                                                                        |

```bash
systemctl status unified-social
journalctl -u unified-social -n 80 -o cat
curl -sS http://127.0.0.1:4777/v1/health
curl -sS http://127.0.0.1:4781/v1/health   # may be 403 without the public Host and HTTPS via a trusted proxy
curl -sS https://social.example.com/v1/health
```

## See also

- [`SERVER.md`](SERVER.md) — server layout, standby, cutover from a PC
- [`NETWORK.md`](NETWORK.md) — LAN mode, internet mode, MCP over HTTP
- [`USERS-AND-ROLES.md`](USERS-AND-ROLES.md) — owner-login, invites, tokens, backups
- [`MEDIA.md`](MEDIA.md) — public media links for Instagram
- [`SETUP-WIZARD.md`](SETUP-WIZARD.md), [`TIKTOK.md`](TIKTOK.md), [`YOUTUBE.md`](YOUTUBE.md),
  [`PLATFORM-NOTES.md`](PLATFORM-NOTES.md)
- [`config.example.json`](config.example.json) — shape of `config.json` (placeholders only)
