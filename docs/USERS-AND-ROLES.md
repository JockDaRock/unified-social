# Users, roles and personal tokens

Unified Social started as a one-person app: the PC owner opens it from `unified-social start`,
other devices pair with a code, and agents use per-workspace agent keys. All of that still works
exactly as before. On top of it you can now invite **other people**, give each one a **role per
workspace**, and let everyone create **personal API / MCP tokens** that never exceed their role.

## The owner (you) can't be locked out

- An **owner** user is created automatically by migration `014_users_roles.sql`. The owner is
  above every role, in every workspace, and can't be demoted, disabled or removed.
- The owner link on the PC (`unified-social start` / `unified-social token --url`), paired LAN
  devices and workspace agent keys keep working unchanged. They act as the owner (agent keys
  keep their old, narrower rules).
- The owner has no password by default and doesn't need one on the PC. To sign in with a
  password (for example from a phone over internet mode), set one on the PC:

  ```sh
  unified-social owner-login                 # prompts for a password (hidden), username "owner"
  unified-social owner-login --username alex # also renames the owner's sign-in name
  echo 'long-password' | unified-social owner-login --password-stdin
  unified-social owner-login --unlock-only   # just clear a failed-sign-in lockout
  ```

  This is also the **recovery** path: it only runs on the PC, with access to the data dir.

## Roles and workspace access

- **Only the owner** covers the **whole installation**: every workspace, including ones created
  later, with no assignment. Localhost, the `token --url` link, LAN pairing and agent keys keep
  acting as the owner.
- **Viewer, Editor, Publisher and Admin** are all **assigned per workspace**. A person sees only
  the workspaces they're added to and can have a different role in each (e.g. Admin in one,
  Viewer in another). Requests to any other workspace get `403 workspace_forbidden`, over REST
  and MCP, and `list_workspaces` / `GET /v1/workspaces` list only their workspaces.
- Someone with no assignments sees _"You haven't been added to any workspaces yet"_
  (API: `403 no_workspace`).
- **Admin powers apply only in their assigned workspaces**: delete campaigns, connect accounts,
  workspace settings, and invite/manage people there. They may assign **Viewer, Editor or
  Publisher** in those workspaces (recommended rule). They cannot grant Admin, change another
  Admin, create or delete workspaces, change network/internet settings, rotate agent keys, or
  touch global settings — those stay **owner-only**.
- **Only the owner** grants or removes Admin (role picker on a person, or an invite that includes
  the Admin role). Migration `016_admin_scoped.sql` converted any installation-wide Admin from
  `015` into an Admin membership on every workspace that existed then; new workspaces need an
  explicit Admin assignment.

People only see workspaces they have a role in. The server checks the
role on **every** request (dashboard, REST and MCP); the UI only hides or disables what you
can't do.

| Capability                                                       | Viewer | Editor | Publisher | Admin | Owner |
| ---------------------------------------------------------------- | :----: | :----: | :-------: | :---: | :---: |
| Read inbox, posts, campaigns, analytics, trends, media           |   ✓    |   ✓    |     ✓     |   ✓   |   ✓   |
| Create posts, upload media                                       |        |   ✓    |     ✓     |   ✓   |   ✓   |
| Edit Suggested / Draft / Pending posts                           |        |   ✓    |     ✓     |   ✓   |   ✓   |
| Create / edit / archive campaigns, tag posts                     |        |   ✓    |     ✓     |   ✓   |   ✓   |
| Draft replies, triage the inbox                                  |        |   ✓    |     ✓     |   ✓   |   ✓   |
| Refresh/search trends & creators (spend caps apply), in-app AI   |        |   ✓    |     ✓     |   ✓   |   ✓   |
| Approve, schedule, publish posts                                 |        |        |     ✓     |   ✓   |   ✓   |
| Edit any editable post (scheduled, failed), drag on the board    |        |        |     ✓     |   ✓   |   ✓   |
| Move back to Draft (unschedule), delete posts                    |        |        |     ✓     |   ✓   |   ✓   |
| Send replies                                                     |        |        |     ✓     |   ✓   |   ✓   |
| Every workspace automatically, including new ones                |        |        |           |       |   ✓   |
| Delete campaigns (in assigned workspaces)                        |        |        |           |   ✓   |   ✓   |
| Connect / disconnect accounts, run syncs                         |        |        |           |   ✓   |   ✓   |
| Workspace settings, topics, influencer lists, Bright Data        |        |        |           |   ✓   |   ✓   |
| Invite / assign Viewer, Editor, Publisher in assigned workspaces |        |        |           |   ✓   |   ✓   |
| Grant or change Admin                                            |        |        |           |       |   ✓   |
| Create / delete workspaces, network, agent keys                  |        |        |           |       |   ✓   |
| Global settings, create/delete workspaces, network/internet mode |        |        |           |       |   ✓   |
| Developer apps, agent keys, move/duplicate accounts              |        |        |           |       |   ✓   |
| Disable / re-enable users, password-reset links (on the PC)      |        |        |           |       |   ✓   |

Notes:

- Admins can't change the owner or other Admins, and nobody can lower their own role.
- A per-workspace `admin` row always reads as Admin (the 015 remapping to Publisher is gone).
- Agent keys are owner-only to view or rotate, so an Admin can't break your agent setup.
- The capability map lives in `packages/core/src/permissions.js`; every `/v1` route is mapped in
  `packages/server/src/route-caps.js`. A route missing from the map is owner-only, so new routes
  fail closed.
- When something is refused the API answers `403 forbidden_role` with a plain message, e.g.
  _"Your role (Editor) can't approve posts."_ MCP tools return the same message.

## Analytics by user

Analytics > By user shows, per workspace, the posts each person is responsible for (they approved
them: Approve applies publish now or schedule) and their views, engagements and engagement rate.
Every role can see it (it needs `analytics.read`, which Viewers have), but only for workspaces the
person is assigned to; the owner sees all. A user who is only in another workspace never appears.
Actions through a personal API or MCP token count as that user (channel API or MCP). See
`docs/DEVELOPMENT.md` for the details and the audit-log backfill.

## Inviting people (there is no sign-up)

1. **Manage → Users & roles → Invite someone.** Add one or more workspaces with a role for each
   (Admin included, owner only). Pick how long the link lasts (default 3 days).
2. Send the link (`<your address>/#/invite/<code>`) privately. It works once.
3. They choose a username and password (at least 10 characters) and are signed in.
4. On the same page each person shows workspace chips with a role in each (Admin included):
   change a role, remove a workspace, or **+ Add to workspace**; it applies on their next click, tokens
   included. The owner can **disable** a person (ends their sessions and tokens at once) and, on
   the PC, make a one-time **password-reset link** (24 hours).

Pending invites are listed with a Revoke button. Codes are stored only as hashes.

## Sign-in security

- Passwords: scrypt (N=2^15, r=8, p=1, random 16-byte salt); only the hash is stored.
- Sessions: random 32-byte token in an **httpOnly, SameSite=Strict** cookie (`Secure` and the
  `__Host-` prefix over HTTPS); only its hash is stored. 14 days max, 72 hours idle.
- CSRF: every cookie-authenticated write must send `X-CSRF-Token` (bound to the session).
- Rate limits: 5 wrong passwords lock that account for 15 minutes; 10 failed sign-ins / invite
  lookups per IP in 15 minutes get `429`. Unknown usernames take the same time as real ones.
- Every audit entry records the user and, when used, the token.
- **Not built yet:** TOTP two-factor sign-in (follow-up).

## Personal tokens

**Manage → My tokens** (any signed-in person):

- Name it, pick access (_Everything my role allows_, _Drafting_, _Analytics_, _Read-only_),
  optionally **limit it to specific workspaces** (`workspaceIds: [..]`), and set an expiry
  (30/90/365 days or never). Unrestricted, a token covers all the workspaces you can reach.
- The token (`usp_…`) is shown **once**; only its hash is stored. The list shows when and from
  where each was last used. Revoke stops it at once.
- **Effective access = token scopes ∩ your current role**, recomputed on every request. If your
  role is lowered or you're disabled, your tokens follow immediately.
- Tokens can't create tokens or change passwords.

Use it as `Authorization: Bearer usp_…` for the REST API (`/v1/...`) or the HTTP MCP endpoint
(`/v1/mcp`). The MCP tools are unchanged; tokens see the workspaces their user can.

## Deleting a user (owner only)

On **Manage → Users & roles**, the owner can **Delete** someone (type their username to confirm).
This is a soft-delete: the row stays as a tombstone so audit history that points at them still
resolves (shown as _Deleted user (name)_). What happens:

- Sessions and personal API/MCP tokens are revoked at once (they get `401`).
- Their `workspace_members` rows are removed.
- Pending invites they created, and pending password-reset invites aimed at them, are revoked.
  Invites already used stay for history.
- Their posts, campaigns, media and other content are **untouched** (those tables store text
  actors like `user:sam.k`, not a foreign key).
- The username is freed (`_deleted_<id>` on the tombstone), so you can invite the same username
  again as a new account.

The owner account can't be deleted, and you can't delete yourself. Admins get `403` — delete is
owner-only on the dashboard and REST (`DELETE /v1/users/:id`). There is **no MCP tool** for it,
on purpose.

## Backups and data checks

Migrations are additive only (new tables and columns; nothing dropped or rewritten).

- `unified-social start` takes an automatic SQLite `.backup()` **before** applying any pending
  migration and logs the file name: `<data dir>/unified-social.db.backup-<time>-pre-migrate.db`.
- `unified-social backup` takes one on demand.
- `unified-social verify-data [--json]` prints read-only counts and checksums of workspaces,
  accounts, campaigns, posts, campaign links, schedules, variants, media and pending jobs. Run it
  before and after an upgrade and compare; the output should be identical.
