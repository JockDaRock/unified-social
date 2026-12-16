# Post media and per-platform text

## Post text and per-platform text

A post has a **text for all platforms** (`posts.content`) and one variant per account
(`post_variants.text`). A variant with its own text is a **customized** version, for example a
short X post next to a long LinkedIn post. Each account publishes its own text if it has one,
otherwise the text for all platforms.

**The rule (editor, REST and MCP alike):** a post can be saved when every selected account ends up
with some text. The text for all platforms is optional when every selected account has its own
text. Otherwise the error names what is missing, e.g. _Add text for Instagram (or fill in the text
for all platforms)._ (No accounts and no text: _Write the post text._) When the text for all
platforms is left empty, the first account's text is stored as the post's main text so board
cards, lists and analytics have something to show. Per-platform rules are unchanged and still
come from each platform (e.g. _X post needs text or media._). Shared code:
`packages/core/src/post-text.js` (server) and `packages/web/src/lib/post-text.js` (editor).

In **Edit post**, the Content area:

- **One platform selected:** a single text box, no tabs. It holds exactly what that platform
  publishes, with its counter (e.g. `14/280` for X). A post that only had an X version opens with
  that text in the box; typing there makes it the post text (no hidden second version).
- **Two or more platforms:** tabs **Text for all platforms**, then one per platform.
  - **Text for all platforms**: used by every selected platform without its own text; the note
    under it says which ones, with **Customize for <platform>** links and **Use this text
    everywhere** (drops all customized versions).
  - A platform tab without its own text shows the shared text **read-only** with **Customize for
    <platform>** (copies the shared text into an editable version) and **Edit the text for all
    platforms**. Typing never silently creates a version.
  - A customized tab is labelled **<Platform> only (replaces the text for all platforms)**, has
    its own counter, a **custom** tag on the tab, and **Remove it and use the text for all
    platforms**. An emptied version falls back to the shared text.
  - If something is typed but a platform still has no text, a note under the box says exactly
    which (same message as on save).
- The character counters and the preview tabs follow the selected tab and always show each
  platform's effective text; clicking a counter opens that platform. When the text is too long for
  X, **Customize for X** / **Edit the X text** opens the X tab. **Adapt per platform** (AI) is shown
  only with 2+ platforms.

Agents send per-account text with `variants[].text` in `propose_post` / `update_draft`
(`POST /v1/posts`, `PATCH /v1/posts/:id`); `content` may be omitted or empty when every variant
has its own text. `get_post` returns each variant's `text`, and sending the variants back
unchanged keeps them.

X: the counter warns at 280 characters (weighted). The server does not block longer X text,
because X Premium accounts can post more.

## Media store

Files are uploaded to the PC running Unified Social and kept in `<data dir>/media/<mediaId>.<ext>`
(`%APPDATA%\unified-social\media` on Windows). Migration `012_media_files.sql` adds the
`media_files` table (per workspace: type, MIME type, name, size, SHA-256, width and height).

Accepted: JPEG, PNG, GIF and WebP images up to **20 MB**, and MP4/MOV videos up to **4 GB** by default (`config.media.maxVideoBytes`). Uploads are streamed to disk. Videos also store `width`, `height` and `durationMs` (via `ffprobe` when available, otherwise a plain-JS parse of the MP4/MOV moov atom).
The bytes are sniffed; a file that isn't what it claims to be is refused. Each platform's own
limits are checked per post (below).

A post references an upload as `{ "type": "image", "mediaId": "med_…", "altText": "…" }`. When
the post is published, the job runner reads the stored file. Other forms still work:
`{ "url": "https://…" }` (public URL) and `{ "path": "…" }` (a file **on the PC**).

### In the UI

- **Upload** (file picker) or drag files onto the Media area. This works from paired LAN devices
  too: the file goes to the PC.
- Thumbnails show uploads and https URLs; the preview shows up to 4 items per platform.
- **Media missing — the file isn't on this PC**: shown when a media item points to a path the PC
  can't read (for example a `/Users/...` path an agent on a Mac attached), or an upload whose
  file was deleted. **Replace** uploads a new file in its place, and the alt text is kept. Until
  then, the post can't be approved and publishing fails with `media_missing`.
- Media is shared by all of a post's accounts in the editor. If the accounts had different media
  (possible through the API), the editor says so, and saving gives all accounts the shown media.

### For agents (MCP)

`upload_media` returns a `mediaId`. Pass exactly one of:

- `dataBase64` + `mimeType` (inline, up to 25 MB decoded);
- `url`: a public https URL that the PC downloads;
- `path`: **stdio MCP only** (the MCP server runs on the same PC). `propose_post` /
  `update_draft` also accept `path` items over stdio; the file is read and uploaded for you.

Over HTTP MCP (`/mcp`, for example from a Mac), `path` items are refused with an error that
explains how to upload, before anything is drafted. An agent with a shell can send a large file
directly:

```sh
curl -sS --cacert ~/.unified-social/unified-social-local-ca.pem \
  -H "Authorization: Bearer $UNIFIED_SOCIAL_AGENT_KEY" -H "Content-Type: image/png" \
  --data-binary @launch-day.png \
  "https://<PC-IP>:4780/v1/media/upload?name=launch-day.png"
```

(Use the same credential as the MCP entry: the agent key, or over the internet your personal
token as `$UNIFIED_SOCIAL_TOKEN`. A personal token can act in several workspaces, so add
`-H "X-Unified-Social-Workspace: <id>"` (the id from `list_workspaces`); without it the file goes
to your oldest workspace. Agent keys are fixed to their workspace and don't need it. `--cacert` and the CA file from Network access are only needed on
the LAN listener; drop them for `https://social.example.com`.)

The API refuses (400) agent media `path`s that the PC can't read, with the same hint. The owner
can still save such a post, but it is flagged as above.

### API

| Route                                 | Who          | What                                                                                      |
| ------------------------------------- | ------------ | ----------------------------------------------------------------------------------------- |
| `POST /v1/media/upload?name=`         | owner, agent | raw bytes streamed to disk, `Content-Type: image/*` or `video/*` (default 4 GB video cap) |
| `GET /v1/media/limits`                | owner, agent | `{ maxImageBytes, maxVideoBytes, maxBase64Bytes, chunkBytes }`                            |
| `POST /v1/media/uploads`              | owner, agent | start a chunked upload; returns `{ uploadId, chunkBytes }`                                |
| `PUT /v1/media/uploads/:id`           | owner, agent | append a chunk (raw body + `?offset=`, or JSON `{ offset, dataBase64 }`)                  |
| `POST /v1/media/uploads/:id/complete` | owner, agent | finish the session and store the file                                                     |
| `POST /v1/media`                      | owner, agent | JSON `{ dataBase64, mimeType, name? }` or `{ url, name? }`                                |
| `GET /v1/media`                       | owner, agent | this workspace's uploads, newest first (up to 200)                                        |
| `GET /v1/media/:mediaId`              | owner, agent | one upload (+ `missing`)                                                                  |
| `GET /v1/media/:mediaId/content`      | owner, agent | the file (`nosniff`, sandbox CSP, private cache)                                          |

Device tokens (paired LAN browsers) count as owner. Uploads stay in their workspace: another
workspace gets a 404.

URL downloads: only https without credentials; the host must resolve to public addresses only
(no loopback, private, link-local, CGNAT or metadata addresses), checked again on every redirect
(max 3); 30-second timeout; size capped while streaming; audited as `external.media.download`.

## Platform media rules

| Platform  | Checked per post                                                                                                                                                      | Source                                                                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| X         | up to 4 items; images 5 MB, GIFs 15 MB, videos 512 MB (`tweet_image` / `tweet_gif` / `tweet_video`)                                                                   | https://docs.x.com/x-api/media/quickstart/media-upload-chunked (checked 2026-10-29)                                                                                                                                            |
| LinkedIn  | one video or up to 20 images; images JPG/GIF/PNG under 36,152,320 pixels; videos MP4, 75 KB–500 MB                                                                    | https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api , https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api (li-lms-2026-09, checked 2026-10-29) |
| Instagram | at least one item; images JPEG (PNG uploads are converted) up to 8 MB, as a public https URL or an upload (needs public hosting, see below); reels 3 s–15 min, 300 MB | existing notes in [`PLATFORM-NOTES.md`](PLATFORM-NOTES.md)                                                                                                                                                                     |
| Facebook  | photos (uploads are sent as multipart `source`); one video per post (no photos or link beside it), sent to `POST /{page-id}/videos` by `file_url` when it has a public URL or public hosting, otherwise uploaded in chunks (see Facebook Pages videos below) | existing notes in [`PLATFORM-NOTES.md`](PLATFORM-NOTES.md)                                                                                                                                                                     |

The editor shows these per platform under the preview; the server's validation is final.

## Public media links (Instagram)

Instagram doesn't accept file uploads for images: Meta's servers download each image (and, for
Instagram Login accounts, each video) from a URL. When Unified Social is **publicly hosted**
(internet mode on with an https `publicUrl`, e.g. `https://social.example.com` through a Cloudflare
Tunnel), uploaded media works for Instagram from the dashboard, the REST API and MCP alike:

- **When:** links are minted only at the moment a post is actually published (Publish now, or the
  job runner at the scheduled time), right before the Instagram container is created. Nothing is
  minted at draft, approve or schedule time, so a post scheduled weeks ahead, a rescheduled post,
  a delayed (missed) post or a retried job always gets a fresh link whose lifetime starts then.
- **What:** `https://<publicUrl>/m/<linkId>.<expiry>.<signature>/image.jpg`. The signature is an
  HMAC-SHA256 (secret kept in the vault, created on first use) over the link id, media id,
  rendition and expiry; each link names exactly one stored file. The file name is cosmetic.
- **Lifetime:** `config.media.publicLinks.ttlMinutes` (default **360** = 6 h, allowed 15 min–24 h;
  Instagram containers themselves expire after 24 h). Revoked immediately once the post is
  published. If an attempt fails, its links are cut to `graceMinutes` (default 15; Instagram may
  still be downloading) and the retry mints new ones. Expired rows are deleted after 7 days.
- **Serving:** only the internet-mode listener answers `GET`/`HEAD /m/...` (the PC's loopback and
  LAN listeners return 404). No sign-in is needed for that one path; everything else, including
  `/v1/media/:id/content`, still requires authentication. Responses carry the right
  `Content-Type` and `Content-Length`, support `Range` (206/416), and send
  `Cache-Control: private, no-store` so Cloudflare never caches them. Bad or tampered tokens, path
  tricks and anything else under `/m/` are 404; expired or revoked links are 410. Requests are
  rate-limited per address (`rateLimitPerMinute`, default 600) and every link's first fetch, fetch
  count, last time and address are logged (audit `media.public_link.issue` / `.fetch` / `.revoke`).
- **Formats:** JPEG is passed through; PNG is converted to JPEG (transparency on white) once and
  cached in `<data dir>/media/public/`; GIF and WebP are rejected with a clear message. Images over
  8 MB, reels under 3 s or over 15 min, and videos over 300 MB fail validation.
- **Videos:** Meta only allows the resumable upload (`rupload.facebook.com`) for apps on Facebook
  Login for Business (a `configId` on the Meta app); plain Facebook Login gets HTTP 400. So when
  public hosting is available, stored videos go by link for plain Facebook Login and Instagram
  Login accounts, and Login for Business accounts keep the resumable upload. If a resumable upload
  is rejected with a 4xx (not a rate limit), the publisher retries the post once with a public link
  (audit `post.publish_fallback_link`). `config.media.publicLinks.instagramVideo`: `"auto"`
  (above), `"link"` (always a link) or `"upload"` (resumable upload for Facebook Login accounts).
- **Failure details:** when a platform call fails, its error body (trimmed to 500 characters, tokens
  masked) is stored in the variant's `last_error`, in the `post.publish_failed` audit event
  (`responseBody`) and in the `external.*` audit event of the call.
- **Editing after a partial publish:** variants that already have a publication record are kept
  (not deleted or recreated) when the post is edited, and a variant with a publication is never
  published again (HTTP 409 `already_published`).
- **Not publicly hosted:** only uploaded or local media without a public link is affected. The
  post editor, `POST /v1/posts`, MCP drafts, Setup status and job failures say Instagram can't get
  the file and give two options: (1) turn on internet mode with your public https address, or
  (2) upload the media somewhere public yourself and put its public https URL on the post (JPEG for
  images, up to 8 MB). Approval is refused until one is done (re-checked live, so turning internet
  mode on clears it without editing the post). Posts whose Instagram media are already public
  https URLs validate, approve and publish as before, with or without internet mode.
- **Status:** `GET /v1/media/public-links` (`available`, `reason`, `baseUrl`, `ttlMinutes`,
  `activeLinks`); shown in Setup (Meta / Instagram Login) and Network access > Internet access.

Optional config (`config.json`, all keys optional):

```json
"media": { "publicLinks": { "ttlMinutes": 360, "graceMinutes": 15, "rateLimitPerMinute": 600, "instagramVideo": "auto" } }
```

**Facebook Pages videos** use the same links. When a stored video is published and this installation
is publicly hosted, Facebook gets a link (purpose `facebook.publish`) and fetches it itself (`file_url`
on `POST /{page-id}/videos`); the link is kept for `graceMinutes` after the call because Meta downloads
on its side. A video scheduled natively (10 minutes to 30 days ahead) is handed over the same way at
scheduling time. When the installation isn't publicly hosted, or Facebook can't fetch the link, the
file is uploaded to Facebook in chunks instead (no public hosting needed), and such a post is
published by the local runner at the scheduled time. Facebook photos are uploaded directly
(multipart). Threads isn't built.
