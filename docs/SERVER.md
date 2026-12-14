# Running Unified Social on a Linux server

For a new server, start to finish, see [DEPLOY-PUBLIC-URL.md](DEPLOY-PUBLIC-URL.md). This page
is the layout, standby switch, HTTPS notes, update commands, and the cutover runbook when a PC
hands the schedule to the server.

This is how to run Unified Social on a Linux host behind a public HTTPS hostname (for example
a Cloudflare Tunnel at `https://social.example.com`), and how a local PC can hand the schedule
over to that server.

Replace `social.example.com` and the paths below with your own hostname and layout. Do not
commit a real server IP, SSH command, or tunnel token.

## Layout

| What           | Where                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------- |
| App user       | `unified` (system user, no login shell, home `/opt/unified-social`)                         |
| Code           | `/opt/unified-social/app` (git clone of `main`; `npm ci`, `npm run build`)                  |
| Data dir       | `/var/lib/unified-social` (0700): `unified-social.db`, `config.json`, `vault.key`, `media/` |
| Service        | `/etc/systemd/system/unified-social.service` (`Restart=always`)                             |
| Standby switch | `/etc/systemd/system/unified-social.service.d/10-standby.conf`                              |
| Tunnel         | `cloudflared.service` -> `http://127.0.0.1:4781`                                            |
| Firewall       | allow only SSH (and any admin ports you need); nothing but loopback should reach the app    |

Listeners (all loopback; the app is not meant to be reachable from the internet except through
your HTTPS proxy or tunnel):

- `127.0.0.1:4777` the "PC" listener: owner token, OAuth on 127.0.0.1. It refuses any request
  that carries proxy headers (`Cf-Connecting-IP`, `X-Forwarded-For`, ...), so a tunnel pointed
  at it by mistake can't become an owner shortcut. Reach it with an SSH tunnel:
  `ssh -L 4777:127.0.0.1:4777 user@your-server`, then open `http://127.0.0.1:4777`.
- `127.0.0.1:4781` internet mode (turned on by `UNIFIED_SOCIAL_INTERNET_URL=https://social.example.com`
  in the unit or its `EnvironmentFile`, not by config.json): HTTPS via the trusted local proxy only, Host and Origin
  must be `social.example.com`, sign-in (password + `__Host-` Secure cookie + CSRF) or personal
  tokens only. Owner token, agent keys, pairing and PC-only settings are refused.
- `127.0.0.1:4778` the local https helper for Instagram Login's `https://localhost:4778` redirect.
- No LAN listener (`--no-lan`) unless you explicitly want one on the server.

## Standby

`UNIFIED_SOCIAL_STANDBY=1` (or `start --standby`): the job runner and the sync scheduler are not
started, so queued jobs (scheduled publishes, inbox/metrics syncs, token refreshes, Bright Data
polls) are never claimed, and every outbound HTTP call is refused inside the process. The
journal says `STANDBY MODE: ...` at start and `/v1/health` shows `"standby": true`. It is not a
config.json setting on purpose, so copying config from the PC can't turn it off.

Use it whenever another machine owns the schedule. Only one copy may run without standby.

```bash
systemctl status unified-social
journalctl -u unified-social -n 50 -o cat
curl -s http://127.0.0.1:4777/v1/health        # "standby": true|false
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node /opt/unified-social/app/packages/cli/bin/unified-social.js verify-data
```

## Owner sign-in at https://social.example.com

The web sign-in needs the owner's password. Set it on the server (SSH, typed at a hidden
prompt, never stored in plain text):

```bash
cd /opt/unified-social/app
sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social \
  node packages/cli/bin/unified-social.js owner-login
```

If the owner already had a password on the PC, it came along with the database and works as is.
Over the SSH tunnel, `unified-social token --url` (same `sudo -u unified env ...` prefix) prints
the 127.0.0.1 owner link.

## HTTPS in front of internet mode

A typical setup is a remotely managed Cloudflare Tunnel with one public hostname,
`social.example.com` -> `http://127.0.0.1:4781` (catch-all `http_status:404`). On the server:
`cloudflared service install <token>` (the token stays in the systemd unit; never commit it or
paste it into chat).

You can add an extra layer such as Cloudflare Access (email one-time PIN) on the public
hostname. If you do, add a bypass for `/v1/oauth/*/callback` so platform sign-ins can return, and
for `/v1/m/*` (public media links: Instagram's servers download uploaded images and videos from
there; each link is signed, expires within hours and is revoked once Instagram has the file, see
docs/MEDIA.md). Keep bot-fight / WAF rules from challenging `/v1/m/*` (Meta's fetcher can't solve
challenges), and don't add cache rules for it (responses are `no-store`).

## Updating the code

```bash
# from your machine: git bundle create /tmp/us.bundle main ; scp it to the server
cd /opt/unified-social/app
sudo -u unified git pull --ff-only ../us.bundle main
sudo -u unified env HOME=/opt/unified-social npm ci --no-audit --no-fund
sudo -u unified env HOME=/opt/unified-social npm run build
systemctl restart unified-social          # start backs the DB up first if a migration is pending
```

If the unit loads `build/<env>/unified-social.env` ([`DEPLOY-PUBLIC-URL.md`](DEPLOY-PUBLIC-URL.md#7-systemd-unit)),
build with `npm run build -- deploy/environments/<env>.env` instead.

## Cutover runbook (the server takes over the schedule)

Goal: a few minutes of downtime, in a gap of at least 15 minutes between scheduled publishes.

1. **Pick the gap.** List the queued publish times (Publishing, or read them from the current
   machine read-only) and start right after a publish, with at least 15 minutes to the next.
2. **Stop the PC app.** Ctrl+C in its terminal (or stop the `node ... start --lan` process).
   Confirm nothing listens on 4777/4780.
3. **Final snapshot on the PC** (read-only on the data dir, e.g. `%APPDATA%\unified-social` on
   Windows):
   `node scripts/snapshot-for-transfer.js C:\Users\alex\us-migrate\final-<time>` then
   `verify-data` on the PC; the two reports must match. `tar.exe -cf final.tar -C <snapshot> .`
4. **Move it** to the server and compare SHA-256 at each hop.
5. **Swap the data on the server:**
   ```bash
   systemctl stop unified-social
   mv /var/lib/unified-social /var/lib/unified-social.prev-$(date +%Y%m%d%H%M)
   install -d -o unified -g unified -m 0700 /var/lib/unified-social
   tar -xf /root/final.tar -C /var/lib/unified-social
   cd /var/lib/unified-social && mkdir -p migration && mv media-manifest.json verify-snapshot.txt migration/
   chown -R unified:unified . && find . -type d -exec chmod 700 {} + && find . -type f -exec chmod 600 {} +
   node /opt/unified-social/app/scripts/check-transfer.js /var/lib/unified-social migration/media-manifest.json
   sudo -u unified env UNIFIED_SOCIAL_HOME=/var/lib/unified-social node /opt/unified-social/app/packages/cli/bin/unified-social.js verify-data
   ```
   Every verify-data line must equal the PC's; check-transfer must say `true` three times.
6. **Turn standby off and start:**
   ```bash
   rm /etc/systemd/system/unified-social.service.d/10-standby.conf
   systemctl daemon-reload && systemctl start unified-social
   journalctl -u unified-social -n 20 -o cat   # "Job runner and sync scheduler started."
   curl -s http://127.0.0.1:4777/v1/health    # "standby": false
   ```
7. **Confirm jobs are claimed:** within ~2 minutes new `sync_inbox` jobs move to `done`, and the
   next scheduled post publishes on time (Publishing shows it as published).
8. **Keep the PC from taking the schedule back:** update the PC repo, then set
   `UNIFIED_SOCIAL_STANDBY=1` for that user. If the app is started on the PC again, it starts in
   standby and publishes nothing.

### Rollback to the PC

1. Server: put `10-standby.conf` back, `systemctl daemon-reload && systemctl restart unified-social`.
2. If the server ran live for a while, its database is now the newest: snapshot it on the server
   (`node scripts/snapshot-for-transfer.js /root/back-<time> --data-dir /var/lib/unified-social`),
   bring it to the PC, and restore it into the PC data dir with the app stopped (keep the PC's
   old files in a dated folder first). If it ran only minutes and nothing changed, skip this.
3. PC: remove `UNIFIED_SOCIAL_STANDBY` and start the app as before (`npm start -- --lan`).
