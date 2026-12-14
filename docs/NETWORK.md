# Network mode (LAN access)

Network mode lets other devices on your local network (for example, a Mac on the same Wi-Fi as
the Windows PC that runs Unified Social) use the web UI, and lets MCP clients on those devices
connect over HTTP. It is **off by default**.

What stays the same when it is on:

- The PC keeps using `http://127.0.0.1:4777` (loopback). That listener is unchanged.
- Connecting accounts (OAuth sign-ins) works **only on the PC**, because each platform redirects
  back to `localhost`. From another device, Setup says so and the OAuth routes answer
  `403 pc_only`.
- `unified-social mcp` (stdio) keeps working.

## Turn it on

For one run:

```bash
npm start -- --lan                    # builds the UI, then starts with network mode on
npm run serve -- --lan --no-open      # same without rebuilding
node packages/cli/bin/unified-social.js start --lan [--lan-port 4780] [--lan-http]
```

Or save it: **Manage > Network access > Allow access from my network**. The setting is stored
in `config.json` as `network: { enabled, port, plainHttp }` (default port 4780) and takes
effect at once (no restart). `--no-lan` turns it off for one run. Changing a setting in the UI
replaces the `--lan` flag for the rest of the run.

On start the CLI prints the LAN URLs, the MCP URL and the CA fingerprint:

```
Network mode is ON (--lan). Other devices on your network can open:
  https://192.168.1.40:4780/
  https://my-pc.local:4780/
  https://my-pc:4780/
MCP over HTTP: https://192.168.1.40:4780/v1/mcp  (Bearer <workspace agent key>)
Certificate: local CA "Unified Social local CA"
  CA SHA-256 fingerprint: E2:94:…:C4:43
  Download it from any device: https://192.168.1.40:4780/v1/network/cert.pem
Pair a browser: open Network access on this PC and create a pairing code.
Windows will ask to allow Node.js through the firewall: allow it on Private networks only.
```

### Windows firewall

The first time network mode listens, Windows Defender Firewall asks whether to allow
**Node.js JavaScript Runtime**. Tick **Private networks** only and leave **Public** unticked.
Unified Social never changes firewall rules itself.

Check or change it later: **Windows Security > Firewall & network protection > Allow an app
through firewall > Node.js JavaScript Runtime** (Private only). Also make sure the Wi-Fi or
Ethernet network is set to **Private** (Settings > Network & internet > your network > Network
profile type). On a Public network, other devices cannot reach the PC.

## Security model

- **Separate listener.** A second server on `0.0.0.0:<port>`. Sockets from non-private
  addresses are closed at once; every request is checked again.
- **Private sources only.** 10/8, 172.16/12, 192.168/16, link-local 169.254/16 and fe80::/10,
  ULA fc00::/7, and loopback. Carrier-grade NAT (100.64/10, used by Tailscale) and public
  addresses get `403 forbidden_network`. IPv6 on the LAN listener is not offered (it listens on
  IPv4).
- **Host/Origin allowlist** for the LAN listener: loopback plus the PC's LAN IPs, hostname and
  `hostname.local`. The loopback listener keeps its loopback-only check.
- **HTTPS by default.** On first use the PC creates a local CA ("Unified Social local CA", 10
  years, kept in the encrypted vault) and a server certificate from it (397 days). The server
  certificate's SANs are the LAN IPv4 addresses, the hostname, `hostname.local`, `localhost`,
  127.0.0.1 and ::1. It is issued again automatically when the PC's address changes (checked
  every 5 minutes) or a month before it expires. The CA certificate (no private key) is public at
  `/v1/network/cert.pem`. Check its SHA-256 fingerprint against the one on the PC before you
  trust it.
- **Plain HTTP** (`--lan-http` or the setting) is opt-in. It shows a warning: tokens, agent keys
  and data cross the network unencrypted.
- **No owner token over the network.** The owner token stays on the PC. Browsers pair with a
  one-time code instead, and MCP clients use workspace agent keys.
- **Lockout.** 20 failed attempts (bad tokens, keys or pairing codes) from one address within 10
  minutes lock that address out for 15 minutes (`429` with `Retry-After`). This applies to the
  LAN listener only.

## Pair a browser (Mac, phone, tablet)

1. On the PC, open **Network access** and click **Pair a device**. An 8-character code appears
   (for example `K7QM-3XPD`). It works once, expires after 10 minutes, and a new code replaces
   the previous one.
2. On the other device, open one of the LAN URLs. Until you trust the CA (below), the browser
   warns about the certificate.
3. Type the code and a device name, then click **Pair**. The device keeps its own token (only a
   SHA-256 hash is stored on the PC) in the browser's local storage.

A paired device can do everything the owner can in the UI except: connect accounts (OAuth),
change network settings, create pairing codes, and revoke other devices. It can revoke itself.
**Network access > Paired devices** on the PC lists every device (paired, last seen, IP) and
revokes one at once. There is no QR code (it would need a new dependency).

### Trust the CA on a Mac (optional, for the browser)

Not tested on a Mac:

```bash
mkdir -p ~/.unified-social
curl -fsSk https://<PC-IP>:4780/v1/network/cert.pem -o ~/.unified-social/unified-social-local-ca.pem
openssl x509 -in ~/.unified-social/unified-social-local-ca.pem -noout -fingerprint -sha256   # must match the PC
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/.unified-social/unified-social-local-ca.pem
```

Safari and Chrome use the macOS keychain. Firefox has its own store (Settings > Privacy &
Security > Certificates > View Certificates > Authorities > Import). `curl -k` is safe only for
this download, because you check the fingerprint straight after.

## MCP over HTTP

`POST /v1/mcp` serves Streamable HTTP MCP with the official `@modelcontextprotocol/sdk`
(stateless, JSON responses; GET/DELETE return 405). It is on both listeners:

- PC: `http://127.0.0.1:4777/v1/mcp`
- LAN: `https://<PC-IP>:4780/v1/mcp`

Auth: `Authorization: Bearer <workspace agent key>`. The key picks the workspace, so add **one
MCP entry per workspace**. The owner token and device tokens are refused (403). Keys are under
**Network access > Agent keys** (Show, Copy, Rotate) and in `config.json`
(`workspaceAgentTokens`).

The tools and guardrails are the same as stdio: each tool call goes through the app's own `/v1`
routes with the agent key, so agents can only read, draft and propose inside their workspace
(`owner_only` and `workspace_forbidden` otherwise), and calls are audited as `agent:mcp`.
`/.well-known/*` answers a JSON 404, so clients don't mistake the UI for OAuth metadata.

### Media from another computer

An HTTP MCP server can't read files on the agent's computer, so a media `path` such as
`/Users/you/pic.png` is refused with an explanation (nothing is drafted). Upload first through the
same MCP connection with `upload_media` (`dataBase64` up to 25 MB, or a public https `url`) or the
chunked `start_media_upload` / `append_media_upload` / `finish_media_upload` tools, or with
`curl --data-binary` to `<this address>/v1/media/upload?name=pic.png`, then attach
`{ "type": "image", "mediaId": "med_…" }`. The curl hint the tools show names the credential the
connection uses: a personal token (`Bearer usp_…`, e.g. `https://social.example.com/v1/mcp` through
`mcp-remote`) or an agent key. For personal tokens it adds `-H "X-Unified-Social-Workspace: <id>"`
(they can act in several workspaces; without it the oldest one is used). It includes `--cacert` only on the LAN listener (self-signed local
CA); the internet address has a real certificate. Over the internet agent keys are refused unless
`allowAgentKeys` is on, and the 401 (`agent_keys_disabled`) says to use a personal token. Paired browsers upload from the Edit post modal. See
[`MEDIA.md`](MEDIA.md).

### Client configs

Replace `<PC-IP>` (or use `hostname.local`), `<AGENT_KEY>` and `<you>`. **Network access >
Client setup** fills these in for you. First save the CA on the Mac (the first two commands
above); every client below needs it unless you use plain HTTP.

**Claude Code (tested: Claude Code 2.1.312 on Linux, `claude mcp list` → Connected)**

```bash
export NODE_EXTRA_CA_CERTS="$HOME/.unified-social/unified-social-local-ca.pem"   # put this in ~/.zshrc
claude mcp add --transport http unified-social-default https://<PC-IP>:4780/v1/mcp \
  --header "Authorization: Bearer <AGENT_KEY>"
claude mcp list
```

Without the CA, `claude mcp list` reports `SELF_SIGNED_CERT_IN_CHAIN`. A wrong key reports
`HTTP 401` with "Missing or invalid agent key". (Claude Code's native build also reads the OS
trust store, so a CA trusted in the macOS keychain may be enough on its own. Not tested.)

**Claude Desktop on macOS, through `mcp-remote` (the mcp-remote bridge is tested: 0.15.2, Linux,
29 tools; Claude Desktop itself is not)**

`~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "unified-social-default": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote@0.15.2",
        "https://<PC-IP>:4780/v1/mcp",
        "--header",
        "Authorization:${AUTH_HEADER}"
      ],
      "env": {
        "AUTH_HEADER": "Bearer <AGENT_KEY>",
        "NODE_EXTRA_CA_CERTS": "/Users/<you>/.unified-social/unified-social-local-ca.pem"
      }
    }
  }
}
```

Notes:

- It needs Node.js on the Mac (`npx`). Restart Claude Desktop after saving.
- `Authorization:${AUTH_HEADER}` has no space on purpose (mcp-remote's workaround for clients
  that split arguments on spaces).
- With plain HTTP, add `"--allow-http"` to `args` and drop `NODE_EXTRA_CA_CERTS`.
- **Settings > Connectors** (custom connectors) does not work for this: Anthropic connects to those
  from its cloud, which cannot reach a private IP.
- Not confirmed: one report (anthropics/claude-code#55169) says MCP processes started by
  Claude Desktop on macOS could not reach LAN addresses (`EHOSTUNREACH`). If that happens, run
  this relay in Terminal (outside Claude):

  ```bash
  node -e "require('net').createServer(c=>{const s=require('net').connect(4780,'<PC-IP>');c.pipe(s).pipe(c);s.on('error',()=>c.destroy());c.on('error',()=>s.destroy())}).listen(4780,'127.0.0.1')"
  ```

  Then use `https://localhost:4780/v1/mcp` in the config. The certificate covers `localhost`.

**Cursor (`~/.cursor/mcp.json`). Recommended: the same `mcp-remote` entry as Claude Desktop
(not tested in Cursor):**

```json
{
  "mcpServers": {
    "unified-social-default": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote@0.15.2",
        "https://<PC-IP>:4780/v1/mcp",
        "--header",
        "Authorization:${AUTH_HEADER}"
      ],
      "env": {
        "AUTH_HEADER": "Bearer <AGENT_KEY>",
        "NODE_EXTRA_CA_CERTS": "/Users/<you>/.unified-social/unified-social-local-ca.pem"
      }
    }
  }
}
```

Cursor's built-in HTTP client also takes Streamable HTTP. This is the format from Cursor's docs,
but it was not tested here. Cursor does not document how to trust a self-signed CA, so with
HTTPS it may fail with a certificate error:

```json
{
  "mcpServers": {
    "unified-social-default": {
      "url": "https://<PC-IP>:4780/v1/mcp",
      "headers": { "Authorization": "Bearer <AGENT_KEY>" }
    }
  }
}
```

`hostname.local` from the Mac needs mDNS to resolve the Windows PC's name. That is not tested;
use the IP address if it fails.

## API

All are owner routes (`/v1`) unless marked otherwise. See `docs/openapi.json`.

| Route                         | Who                     | What                                                                   |
| ----------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `GET /network`                | owner, device           | status, URLs, MCP URLs, fingerprints, SANs, firewall note, `via`       |
| `PUT /network`                | PC only                 | `{ enabled, port, plainHttp }`; starts/stops/restarts the LAN listener |
| `GET /network/cert.pem`       | public                  | the CA certificate                                                     |
| `POST /network/pairing-codes` | PC only                 | one-time code (10 min)                                                 |
| `POST /pairing/claim`         | public (rate-limited)   | `{ code, name }` → device token (once)                                 |
| `GET /network/devices`        | owner, device           | paired devices                                                         |
| `DELETE /network/devices/:id` | PC; a device for itself | revoke                                                                 |
| `GET /network/agent-keys`     | owner, device           | each workspace's agent key                                             |
| `GET /health`                 | public                  | now includes `via: "local" \| "lan"`                                   |

Data: migration `011_network_devices.sql` adds `paired_devices` and `pairing_codes` (hashes
only). Certificates and keys are in the vault (`local-tls:lan-ca:*`, `local-tls:lan:*`).

## Internet mode (advanced, opt-in)

Internet mode lets **invited people** (see [USERS-AND-ROLES.md](USERS-AND-ROLES.md)) use
Unified Social from anywhere. It is a **third listener** (default `127.0.0.1:4781`), separate from
the PC listener (4777) and the LAN listener. It is off unless you turn it on.

What it accepts and refuses:

- Only **signed-in users** (password + session cookie) and **personal tokens** (`usp_…`).
- Refused there: the owner link/token, paired LAN devices, and agent keys (unless you set
  `allowAgentKeys: true`, which shows a warning). Local shortcuts are never honored remotely,
  and PC-only routes (network settings, reset links) answer `403`.
- **Connecting accounts** works there for the signed-in **owner** only, through the public
  redirect URI `https://<publicUrl>/v1/oauth/<platform>/callback` (Setup shows it under the
  loopback one; register both with the platform). The callback is checked against the single-use
  state, and a sign-in started on one address can't finish on the other. TikTok's desktop login
  accepts only `127.0.0.1`, so its routes stay PC-only (use an SSH tunnel on a server).
- **HTTPS only**: either the listener's own certificate (`tlsCertFile` + `tlsKeyFile`) or a
  reverse proxy / tunnel that terminates HTTPS and is listed in `trustedProxies` (its
  `X-Forwarded-Proto: https` is then trusted). Plain-HTTP requests are refused unless
  `trustGatewayHttp` is set (`UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP=true`, for an API gateway that
  terminates HTTPS on a private network; see [`DEPLOY-CISCO-DEVNET.md`](DEPLOY-CISCO-DEVNET.md)).
- **Host and Origin** must match `publicUrl`. The Origin may also be that of `uiUrl`
  (`UNIFIED_SOCIAL_UI_URL`, a separately hosted dashboard), and `trustGatewayHost`
  (`UNIFIED_SOCIAL_TRUST_GATEWAY_HOST=true`) skips the Host check for a gateway that rewrites it. Cookies are `Secure`, `__Host-`, SameSite=Strict;
  HSTS and other security headers are sent.
- The PC listener (4777) refuses requests carrying proxy headers, so a tunnel pointed at the
  wrong port can't turn into an owner shortcut.
- **Public media links** (`GET`/`HEAD /v1/m/<signed token>/<name>`) are the one path served without
  sign-in, and only on this listener: Instagram downloads uploaded images and videos from there
  while a post publishes. Each link names one file, is signed, expires within hours and is
  revoked once Instagram has the file (see [`MEDIA.md`](MEDIA.md#public-media-links-instagram)).

### Step by step (Cloudflare Tunnel on the PC)

1. On the PC, give yourself a password: `unified-social owner-login`.
2. Invite the people who need access (Manage → Users & roles) — you can do this before going
   online; invite links use the public URL once it is set.
3. Install `cloudflared` and create a tunnel for a hostname you own, e.g.
   `social.example.com`, with the service **`http://127.0.0.1:4781`** (never 4777).
4. In Manage → Network access → **Internet access**, enter `https://social.example.com`, keep
   trusted proxies `127.0.0.1, ::1` (cloudflared runs on the PC), and click **Turn on**. Or:
   `PUT /v1/network/internet` with `{ "enabled": true, "publicUrl": "https://social.example.com" }`
   from the PC. The setting is saved in `config.json` under `internet`.
5. Open `https://social.example.com` from a phone off your Wi-Fi: you should see the sign-in
   page. The status pill shows `On · listening`; any problem is listed in red.
6. Optional: Cloudflare Access in front of the tunnel adds a second login layer (recommended
   until TOTP is built).

**Caddy / nginx instead:** proxy `https://social.example.com` → `http://127.0.0.1:4781`, set
`X-Forwarded-Proto`, and list the proxy's IP in `trustedProxies` if it runs on another machine
(then bind with `bindHost`). **Direct HTTPS:** set `tlsCertFile`/`tlsKeyFile` (e.g. from
Let's Encrypt) and forward the router port to 4781.

### Honest tradeoffs

- Anything on the internet gets probed. Your safety is now the strength of every invited
  person's password; there is no two-factor sign-in yet (use Cloudflare Access if you can).
- The PC must stay on and online; Unified Social is not a hosted service.
- Connecting social accounts from the internet address needs the public redirect URI added in
  each platform's developer console, and only the owner can do it. TikTok stays loopback-only.
- A compromised Admin account can disconnect accounts and change workspace settings in the
  workspaces it administers (not global settings, agent keys or other workspaces). Give Admin
  sparingly; Publisher is enough for most teammates.
- Personal tokens are bearer secrets: anyone holding one acts as that person (within its
  scopes). Prefer short expiries and narrow scopes, and check _last used_.

| Route                   | Who     | What                                                          |
| ----------------------- | ------- | ------------------------------------------------------------- |
| `GET /network/internet` | owner   | settings, status, problems, warnings                          |
| `PUT /network/internet` | PC only | `{ enabled, publicUrl, trustedProxies, port, bindHost, ... }` |
