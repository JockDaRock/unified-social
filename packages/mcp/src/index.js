import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import fs from "node:fs/promises";
import nodePath from "node:path";
import { z } from "zod";

export const VERSION = "0.1.0";

/**
 * Minimal client for the local API used by the MCP tools.
 *
 * Workspaces: every workspace has its own agent key, and a key only reaches its own workspace.
 * Pass `keys` (an array, or a function re-read on every call so rotated or new keys are picked
 * up) as `[{ workspaceId, token }]`; `token` alone is a single key for one workspace.
 * `call(path, { workspace })` uses the key of that workspace id, or the first key when omitted.
 * @param {{ baseUrl: string, token?: string, keys?: Array<{workspaceId: number, token: string}> | (() => Array<{workspaceId: number, token: string}>), fetch?: typeof fetch }} opts
 */
export function createApiClient({ baseUrl, token, keys, fetch: doFetch = globalThis.fetch }) {
  const keyList = () => {
    const k = typeof keys === "function" ? keys() : keys;
    if (k?.length) return k;
    if (token) return [{ workspaceId: null, token }];
    throw new Error(
      "No Unified Social agent key found. Start Unified Social once to create config.json.",
    );
  };
  const pick = (workspace) => {
    const all = keyList();
    if (workspace == null) return all[0];
    const k =
      all.find((x) => x.workspaceId === workspace) ??
      (all.length === 1 && all[0].workspaceId == null ? all[0] : null);
    if (!k)
      throw new Error(
        `This MCP server has no agent key for workspace ${workspace}. Each workspace has its own key; run \`unified-social mcp\` without --workspace (all workspaces) or include ${workspace}.`,
      );
    return k;
  };

  /** `raw` ({ data: Buffer, contentType }) sends bytes instead of JSON (file uploads). */
  async function call(path, { method = "GET", body, raw, workspace } = {}) {
    const key = pick(workspace);
    let res;
    try {
      res = await doFetch(`${baseUrl}/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${key.token}`,
          "x-unified-social-actor": "mcp",
          ...(key.workspaceId != null
            ? { "x-unified-social-workspace": String(key.workspaceId) }
            : {}),
          ...(raw
            ? { "content-type": raw.contentType }
            : body
              ? { "content-type": "application/json" }
              : {}),
        },
        body: raw ? raw.data : body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error(
        `Unified Social is not running at ${baseUrl}. Start it with \`unified-social start\`.`,
      );
    }
    const json = await res.json().catch(() => ({}));
    if (res.status === 403 && json.error === "forbidden_role")
      // Permission errors read as they are: "Your role (Editor) can't approve posts."
      throw new Error(`${json.message} (${method} ${path}, HTTP 403)`);
    if (!res.ok)
      throw new Error(`${method} ${path} failed: HTTP ${res.status} ${json.message ?? ""}`);
    return json;
  }

  /** Every workspace reachable with the configured keys (each key sees only its own). */
  call.listWorkspaces = async () => {
    const out = new Map();
    for (const k of keyList()) {
      for (const w of await call("/workspaces", { workspace: k.workspaceId ?? undefined }))
        if (k.workspaceId == null || w.id === k.workspaceId) out.set(w.id, w);
    }
    return [...out.values()].sort((x, y) => x.id - y.id);
  };
  return call;
}

const asText = (data) => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
const asError = (err) => ({
  content: [{ type: "text", text: String(err.message ?? err) }],
  isError: true,
});
const wrap = (fn) => async (args) => {
  try {
    return asText(await fn(args));
  } catch (err) {
    return asError(err);
  }
};

const mediaItem = z.object({
  type: z.enum(["image", "video"]),
  mediaId: z
    .string()
    .regex(/^med_[a-f0-9]{24}$/)
    .optional()
    .describe("An upload from upload_media (preferred: works from any computer)"),
  url: z
    .string()
    .url()
    .optional()
    .describe(
      "Public https URL. Instagram has two options: a public https URL you host yourself (JPEG for images, up to 8 MB; works whether or not Unified Social is publicly hosted), or an uploaded mediaId, which only works when Unified Social is publicly hosted (internet mode) because it is shared through a temporary link at publish time.",
    ),
  path: z
    .string()
    .optional()
    .describe(
      "Local file path. Only when this MCP server runs on the same PC as Unified Social (stdio): the file is read and uploaded for you. Over HTTP MCP (/mcp, e.g. from a Mac) paths are refused: call upload_media first and pass mediaId.",
    ),
  altText: z.string().optional(),
});
const publishModeArg = z
  .enum(["now", "schedule"])
  .nullable()
  .optional()
  .describe(
    "What the user's Approve does: 'now' = publish immediately on approval, 'schedule' = schedule for suggestedTime. Only the user can approve.",
  );
const campaignIdsArg = z
  .array(z.number().int().positive())
  .max(50)
  .optional()
  .describe("Campaign ids (0..n) from list_campaigns; replaces the post's campaign list");
const variantInput = z.object({
  accountId: z.number().int().positive().describe("From list_accounts"),
  text: z
    .string()
    .max(10000)
    .optional()
    .describe(
      "Per-account text (a tailored version, e.g. a shorter X post); defaults to content. The user can edit each version in the UI.",
    ),
  link: z.string().url().optional().describe("Facebook link posts"),
  media: z.array(mediaItem).max(20).optional(),
  mentions: z
    .array(
      z.object({
        urn: z
          .string()
          .describe(
            "LinkedIn Page URN from lookup_linkedin_mention, e.g. urn:li:organization:1063",
          ),
        text: z
          .string()
          .optional()
          .describe(
            "The mention exactly as written in the text: the exact Page name, or @ followed by it (default @Name). Case sensitive.",
          ),
        name: z
          .string()
          .optional()
          .describe("The exact Page name (optional; must match the lookup)"),
        start: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe(
            "Offset of text in the variant/reply text (UTF-16), only needed when the same mention text appears more than once",
          ),
      }),
    )
    .max(20)
    .optional()
    .describe(
      "LinkedIn Page mentions in this text. Look each Page up first with lookup_linkedin_mention and write its insertText (e.g. @Cisco) in the text. Unified Social stores the mentions and formats them for LinkedIn when the post is published. Omit to keep stored mentions; [] removes them.",
    ),
  title: z.string().max(100).optional().describe("YouTube title (also accepted in options.title)"),
  options: z
    .record(z.string(), z.any())
    .optional()
    .describe(
      "Per-platform fields. YouTube: title (required), tags, categoryId, privacyStatus (public|unlisted|private; default public), madeForKids (default false), containsSyntheticMedia (default false), shorts, thumbnailMediaId. " +
        "TikTok Direct Post (accounts whose tiktokPostMode.mode is direct): options.tiktok = { privacyLevel (required, no default; one of get_tiktok_creator_info privacyLevelOptions), allowComment, allowDuet, allowStitch (default false; ignored when the creator has them off), commercialContent (default false), yourBrand, brandedContent (when commercialContent is true at least one is required; brandedContent can't be SELF_ONLY), isAigc }. Text is the TikTok caption (max 2200). A person must still approve before it posts.",
    ),
});

const EXT_MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
};
/** How to get a file from another computer into the media store (MCP over HTTP). */
const REMOTE_UPLOAD_OPTIONS =
  "From another computer: call upload_media with dataBase64 (the file's bytes, base64; up to 25 MB) through this same MCP connection, or start_media_upload / append_media_upload / finish_media_upload for larger files; or pass a public https url (to upload_media, or directly in the post media).";
const REMOTE_PATH_ERROR = (p) =>
  `Media path ${p} is a file on your computer, but this MCP server runs on the computer hosting Unified Social and cannot read it. ${REMOTE_UPLOAD_OPTIONS} Then use { "type": "image", "mediaId": "<mediaId>" } in the post.`;

/**
 * The curl way to upload (MCP over HTTP), naming the credential this connection actually uses
 * (never the secret itself). `--cacert` only for the LAN listener's self-signed local CA; the
 * internet address has a real certificate (e.g. Cloudflare).
 * @param {{ uploadUrl?: string, credential?: "personal"|"agent", selfSignedCa?: boolean }} o
 */
export function curlUploadHint({ uploadUrl, credential = "agent", selfSignedCa } = {}) {
  if (!uploadUrl) return "";
  const ca =
    (selfSignedCa ?? uploadUrl.startsWith("https:"))
      ? "--cacert ~/.unified-social/unified-social-local-ca.pem "
      : "";
  const personal = credential === "personal";
  const envVar = personal ? "UNIFIED_SOCIAL_TOKEN" : "UNIFIED_SOCIAL_AGENT_KEY";
  const which = personal
    ? "the same personal token (Bearer usp_...) as this MCP connection"
    : "the same agent key as this MCP connection";
  // Personal tokens can act in several workspaces (default: the oldest one they have a role in);
  // agent keys are fixed to their own workspace.
  const ws = personal ? '-H "X-Unified-Social-Workspace: <id>" ' : "";
  const wsNote = personal
    ? "; replace <id> with the workspace id from list_workspaces (without the header the file goes to your oldest workspace)"
    : "";
  return ` Or, with a shell: curl -sS ${ca}-H "Authorization: Bearer $${envVar}" ${ws}-H "Content-Type: image/png" --data-binary @FILE "${uploadUrl}?name=FILE" (set ${envVar} to ${which}${wsNote}; prints the mediaId).`;
}

const workspaceArg = z
  .union([z.number().int().positive(), z.string().min(1).max(60)])
  .optional()
  .describe(
    "Workspace id or name from list_workspaces. Omit to use the default workspace (the first one this MCP server has a key for).",
  );

/**
 * Build the MCP server. Tools only call the local API with AGENT keys, so the server enforces
 * the guardrails: agents can read and create/edit drafts, but cannot approve, schedule, publish,
 * send replies, connect accounts or change settings. The user does those in the Unified Social UI.
 * Every workspace-scoped tool takes an optional `workspace` (id or name).
 * @param {{ call: ((path: string, opts?: object) => Promise<any>) & { listWorkspaces?: () => Promise<any[]> } }} deps
 */
export function createMcpServer({
  call,
  localFiles = false,
  readFile = fs.readFile,
  uploadUrl,
  credential,
  selfSignedCa,
}) {
  /** Over HTTP from another computer: the agent's own shell can also send a file with curl. */
  const curlHint = curlUploadHint({ uploadUrl, credential, selfSignedCa });
  const remotePathError = (p) => REMOTE_PATH_ERROR(p) + curlHint;
  const server = new McpServer({ name: "unified-social", version: VERSION });
  const listWorkspaces = () => (call.listWorkspaces ? call.listWorkspaces() : call("/workspaces"));
  /** Workspace id or name -> id (undefined = default). */
  const resolveWs = async (workspace) => {
    if (workspace === undefined || workspace === null || workspace === "") return undefined;
    if (typeof workspace === "number") return workspace;
    if (/^\d+$/.test(workspace)) return Number(workspace);
    const all = await listWorkspaces();
    const hit = all.find((w) => w.name.toLowerCase() === workspace.trim().toLowerCase());
    if (!hit)
      throw new Error(
        `Unknown workspace "${workspace}". Available: ${all.map((w) => `${w.id} ${w.name}`).join(", ") || "none"}.`,
      );
    return hit.id;
  };
  /** call() inside a workspace; adds no `workspace` option when the default is used. */
  const callIn = async (workspace, path, opts) => {
    const id = await resolveWs(workspace);
    return id === undefined ? call(path, opts) : call(path, { ...(opts ?? {}), workspace: id });
  };
  const MEDIA_CHUNK = 8 * 1024 * 1024;
  const cantRead = (file, err) =>
    new Error(
      `Can't read ${file} on the computer running this MCP server: ${err.code ?? err.message}. ` +
        "Check the path, or attach a public https URL instead.",
      { cause: err },
    );
  /** Read a local file (stdio only) and upload it to the media store, streaming large files. */
  const uploadPath = async (workspace, file, name) => {
    const contentType =
      EXT_MIME[nodePath.extname(file).toLowerCase()] ?? "application/octet-stream";
    const base = name ?? String(file).split(/[\\/]/).pop();
    let size;
    try {
      size = (await fs.stat(file)).size;
    } catch {
      size = null;
    }
    if (size == null || size <= MEDIA_CHUNK) {
      let data;
      try {
        data = await readFile(file);
      } catch (err) {
        throw cantRead(file, err);
      }
      return callIn(workspace, `/media/upload?name=${encodeURIComponent(base)}`, {
        method: "POST",
        raw: { data, contentType },
      });
    }
    const session = await callIn(workspace, "/media/uploads", {
      method: "POST",
      body: { name: base, mimeType: contentType, size },
    });
    const chunk = session.chunkBytes ?? MEDIA_CHUNK;
    let fh;
    try {
      fh = await fs.open(file, "r");
    } catch (err) {
      throw cantRead(file, err);
    }
    try {
      let offset = 0;
      const buf = Buffer.alloc(chunk);
      while (offset < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(chunk, size - offset), offset);
        if (!bytesRead) break;
        await callIn(workspace, `/media/uploads/${session.uploadId}?offset=${offset}`, {
          method: "PUT",
          raw: {
            data: Buffer.from(buf.subarray(0, bytesRead)),
            contentType: "application/octet-stream",
          },
        });
        offset += bytesRead;
      }
    } finally {
      await fh.close();
    }
    return callIn(workspace, `/media/uploads/${session.uploadId}/complete`, { method: "POST" });
  };
  /**
   * Media with a local `path`: over stdio (same PC) the file is uploaded and replaced by its
   * mediaId; over HTTP the agent's computer is not the PC, so the path is refused with a hint.
   */
  const prepareVariants = async (workspace, variants) => {
    if (!variants) return variants;
    const cache = new Map();
    const out = [];
    for (const v of variants) {
      const media = [];
      for (const m of v.media ?? []) {
        if (!m.path || m.url || m.mediaId) {
          media.push(m);
          continue;
        }
        if (!localFiles) throw new Error(remotePathError(m.path));
        if (!cache.has(m.path)) cache.set(m.path, await uploadPath(workspace, m.path));
        const up = cache.get(m.path);
        media.push({
          type: up.type,
          mediaId: up.mediaId,
          ...(m.altText ? { altText: m.altText } : {}),
        });
      }
      out.push(v.media ? { ...v, media } : v);
    }
    return out;
  };
  const q = (params) => {
    const s = new URLSearchParams(
      Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => [k, String(v)]),
    ).toString();
    return s ? `?${s}` : "";
  };

  server.registerTool(
    "health",
    { description: "Check that the local Unified Social service is running." },
    wrap(() => call("/health")),
  );

  server.registerTool(
    "list_workspaces",
    {
      description:
        "Workspaces this MCP server can work in (each is a separate set of accounts, posts, inbox and analytics). Pass a workspace id or name to the other tools.",
    },
    wrap(() => listWorkspaces()),
  );

  server.registerTool(
    "setup_status",
    {
      description:
        "Which platforms are configured and how many accounts are connected in a workspace (read-only).",
      inputSchema: { workspace: workspaceArg },
    },
    wrap(({ workspace }) => callIn(workspace, "/setup/status")),
  );

  server.registerTool(
    "list_accounts",
    {
      description:
        "List the social accounts in a workspace (ids, platform, handle, status). A workspace can have several accounts per platform. Use the ids in propose_post.",
      inputSchema: { workspace: workspaceArg },
    },
    wrap(({ workspace }) => callIn(workspace, "/accounts")),
  );

  server.registerTool(
    "get_tiktok_creator_info",
    {
      description:
        "For a TikTok account in Direct Post mode: the creator's nickname, username, avatar, the allowed privacy levels (privacyLevelOptions), whether comments/duets/stitches are turned off on the account, and the longest video it can post (maxVideoPostDurationSec). Call it before setting options.tiktok on a post. Calls TikTok (20 per minute per account).",
      inputSchema: {
        accountId: z.number().int().positive().describe("A TikTok account id from list_accounts"),
        workspace: workspaceArg,
      },
    },
    wrap(({ accountId, workspace }) =>
      callIn(workspace, `/accounts/${accountId}/tiktok/creator-info`),
    ),
  );

  server.registerTool(
    "lookup_linkedin_mention",
    {
      description:
        "Read-only. Find a LinkedIn Page (company, showcase or school) to mention in a LinkedIn post or reply. Pass the Page URL (https://www.linkedin.com/company/<name>) or its vanity name; LinkedIn does not let apps search Pages by name. Returns the Page urn, exact name, vanity and insertText (e.g. @Cisco). Then write insertText in the LinkedIn text and pass mentions: [{ text: insertText, urn }] to propose_post, update_draft or draft_reply; Unified Social turns it into a real LinkedIn mention when the user publishes. Optionally pass accountId (a LinkedIn account from list_accounts) whose token is used. People cannot be mentioned yet. With no query, lists Pages looked up or mentioned recently in the workspace.",
      inputSchema: {
        query: z
          .string()
          .max(500)
          .optional()
          .describe(
            "LinkedIn Page URL, vanity name, numeric id or urn:li:organization:<id>. Omit to list recent Pages.",
          ),
        accountId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("LinkedIn account to use (from list_accounts)"),
        workspace: workspaceArg,
      },
    },
    wrap(({ query, accountId, workspace }) =>
      query
        ? callIn(workspace, `/linkedin/mentions/lookup${q({ q: query, accountId })}`)
        : callIn(workspace, "/linkedin/mentions/recent"),
    ),
  );

  server.registerTool(
    "list_posts",
    {
      description:
        "List posts on the publishing board, optionally filtered by status or campaign. Each post lists its campaigns and publish_mode.",
      inputSchema: {
        campaignId: z.number().int().positive().optional().describe("Only posts in this campaign"),
        status: z
          .string()
          .optional()
          .describe("suggested, draft, approved, scheduled, published, failed, missed, cancelled"),
        workspace: workspaceArg,
      },
    },
    wrap(({ status, campaignId, workspace }) =>
      callIn(workspace, `/posts${q({ status, campaignId })}`),
    ),
  );

  server.registerTool(
    "get_post",
    {
      description: "One post with its per-account variants, publications and metrics.",
      inputSchema: { id: z.number().int().positive(), workspace: workspaceArg },
    },
    wrap(({ id, workspace }) => callIn(workspace, `/posts/${id}`)),
  );

  server.registerTool(
    "propose_post",
    {
      description:
        "Propose a post for one or more accounts. It lands on the board as a draft (or 'suggested'); the user must approve it in the UI before anything is published. You cannot approve, schedule or publish. You can set what the user's Approve will do: publishMode 'schedule' with a suggestedTime (approving schedules it for that time; setting suggestedTime alone implies this) or 'now' (approving publishes immediately). Add it to campaigns with campaignIds (see list_campaigns); a post can be in none, one or several. Give each account its own `text` to tailor a version (e.g. X within 280 characters); `content` (text for all platforms) can then be left out, but every account must end up with some text. Images/videos: upload them with upload_media and pass { type, mediaId } (a local `path` only works when this MCP server runs on the Unified Social PC). To mention a LinkedIn Page: call lookup_linkedin_mention with the Page URL or vanity name, put the returned insertText (e.g. @Cisco) in the LinkedIn variant text, and pass mentions: [{ text: insertText, urn }] on that variant. Never write LinkedIn URNs into the text yourself. The result lists each variant stored mentions so you can confirm them.",
      inputSchema: {
        content: z
          .string()
          .max(10000)
          .optional()
          .describe(
            "Text for all platforms. Optional when every variant has its own `text`; accounts without their own text use this.",
          ),
        variants: z
          .array(variantInput)
          .max(20)
          .optional()
          .describe("Target accounts (+ per-account text/media)"),
        suggestedTime: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("Suggested publish time (ISO 8601); approving schedules for it"),
        publishMode: publishModeArg,
        campaignIds: campaignIdsArg,
        asSuggestion: z
          .boolean()
          .optional()
          .describe("Put it in the Suggested column instead of Drafts"),
        workspace: workspaceArg,
      },
    },
    wrap(
      async ({
        content,
        variants,
        suggestedTime,
        publishMode,
        campaignIds,
        asSuggestion,
        workspace,
      }) =>
        callIn(workspace, "/posts", {
          method: "POST",
          body: {
            content,
            variants: await prepareVariants(workspace, variants),
            scheduledAt: suggestedTime,
            publishMode,
            campaignIds,
            status: asSuggestion ? "suggested" : "draft",
          },
        }),
    ),
  );

  server.registerTool(
    "create_post_draft",
    {
      description: "Create a simple text draft (no accounts yet). Prefer propose_post.",
      inputSchema: {
        content: z.string().min(1).max(10000).describe("Post text"),
        workspace: workspaceArg,
      },
    },
    wrap(({ content, workspace }) =>
      callIn(workspace, "/posts", { method: "POST", body: { content } }),
    ),
  );

  server.registerTool(
    "update_draft",
    {
      description:
        "Edit a draft or suggested post (content, accounts/variants, suggested time, publish option). Approved or scheduled posts cannot be edited by agents. Sending variants replaces them: include each LinkedIn variant mentions again to keep them (when a variant has no mentions field, its stored mentions are kept unless their text no longer appears, in which case they are dropped and listed in droppedMentions). To mention a LinkedIn Page: call lookup_linkedin_mention with the Page URL or vanity name, put the returned insertText (e.g. @Cisco) in the LinkedIn variant text, and pass mentions: [{ text: insertText, urn }] on that variant. Never write LinkedIn URNs into the text yourself. The result lists each variant stored mentions so you can confirm them. campaignIds replaces the post's campaigns; sent on its own it retags any post (even scheduled or published) without changing its status.",
      inputSchema: {
        id: z.number().int().positive(),
        content: z
          .string()
          .max(10000)
          .optional()
          .describe("Text for all platforms (may be empty if every account has its own text)"),
        variants: z.array(variantInput).max(20).optional(),
        suggestedTime: z.string().datetime({ offset: true }).nullable().optional(),
        publishMode: publishModeArg,
        campaignIds: campaignIdsArg,
        workspace: workspaceArg,
      },
    },
    wrap(async ({ id, content, variants, suggestedTime, publishMode, campaignIds, workspace }) =>
      callIn(workspace, `/posts/${id}`, {
        method: "PATCH",
        body: {
          content,
          variants: await prepareVariants(workspace, variants),
          scheduledAt: suggestedTime,
          publishMode,
          campaignIds,
        },
      }),
    ),
  );

  const campaignFields = {
    name: z.string().min(1).max(120).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
      .describe("Chip color, e.g. #22d3ee"),
    startsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional()
      .describe("YYYY-MM-DD"),
    endsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable()
      .optional()
      .describe("YYYY-MM-DD"),
    brief: z.string().max(10000).optional().describe("Goals, audience, key messages, hashtags"),
  };
  server.registerTool(
    "list_campaigns",
    {
      description:
        "List campaigns in a workspace (id, name, color, dates, status, post counts by stage). Use the ids in propose_post / update_draft campaignIds.",
      inputSchema: {
        status: z.enum(["active", "archived", "all"]).optional().describe("Default active"),
        workspace: workspaceArg,
      },
    },
    wrap(({ status, workspace }) => callIn(workspace, `/campaigns${q({ status })}`)),
  );
  server.registerTool(
    "get_campaign",
    {
      description:
        "One campaign: its brief (follow it when drafting posts for the campaign), dates, counts and posts. Set includeAnalytics for combined views/engagement of its published posts.",
      inputSchema: {
        id: z.number().int().positive(),
        includeAnalytics: z.boolean().optional(),
        workspace: workspaceArg,
      },
    },
    wrap(async ({ id, includeAnalytics, workspace }) => {
      const c = await callIn(workspace, `/campaigns/${id}`);
      return includeAnalytics
        ? { ...c, analytics: await callIn(workspace, `/campaigns/${id}/analytics`) }
        : c;
    }),
  );
  server.registerTool(
    "create_campaign",
    {
      description:
        "Create a campaign (planning data: it never publishes anything). Then add posts to it with campaignIds.",
      inputSchema: { ...campaignFields, name: z.string().min(1).max(120), workspace: workspaceArg },
    },
    wrap(({ workspace, ...body }) => callIn(workspace, "/campaigns", { method: "POST", body })),
  );
  server.registerTool(
    "update_campaign",
    {
      description:
        "Update a campaign's name, color, dates, brief, or archive it (status 'archived'). Deleting campaigns is owner-only (in the app).",
      inputSchema: {
        id: z.number().int().positive(),
        ...campaignFields,
        status: z.enum(["active", "archived"]).optional(),
        workspace: workspaceArg,
      },
    },
    wrap(({ id, workspace, ...body }) =>
      callIn(workspace, `/campaigns/${id}`, { method: "PATCH", body }),
    ),
  );

  server.registerTool(
    "upload_media",
    {
      description: `Upload an image or video to Unified Social's media store and get a mediaId to use in propose_post / update_draft media ({ "type": "image", "mediaId": "..." }). Use this whenever your files are not on the PC running Unified Social (e.g. you connect over HTTP from another computer): send dataBase64 (the file's bytes, base64; up to 25 MB) or a public https url (the PC downloads it; up to 20 MB for images, 4 GB for videos by default). For files over 25 MB from another computer, use start_media_upload / append_media_upload / finish_media_upload. ${localFiles ? "This server runs on the same PC, so `path` (a local file) also works." : `\`path\` is not available over HTTP: the server cannot read your computer's files. ${REMOTE_UPLOAD_OPTIONS}${curlHint}`} Accepts JPEG, PNG, GIF, WebP images and MP4/MOV videos. Platform limits still apply per post (e.g. X images 5 MB). Instagram downloads media from a public web address, so for Instagram either (1) use an upload's mediaId, which only works when Unified Social is publicly hosted (internet mode; check GET /v1/media/public-links), because the file is shared through a temporary link made at publish time (JPEG or PNG images up to 8 MB), or (2) upload the file somewhere public yourself and pass its public https url in the post media instead (JPEG images up to 8 MB), which works either way.`,
      inputSchema: {
        dataBase64: z.string().optional().describe("File contents, base64 (data: URLs are fine)"),
        mimeType: z
          .string()
          .optional()
          .describe("e.g. image/png; required with dataBase64 unless the bytes make it obvious"),
        url: z.string().url().optional().describe("Public https URL for the PC to download"),
        path: z.string().optional().describe("Local file (stdio MCP on the same PC only)"),
        name: z.string().max(200).optional().describe("File name to show in the UI"),
        workspace: workspaceArg,
      },
    },
    wrap(async ({ dataBase64, mimeType, url, path, name, workspace }) => {
      const given = [dataBase64, url, path].filter(Boolean).length;
      if (given !== 1) throw new Error("Pass exactly one of dataBase64, url or path.");
      if (path) {
        if (!localFiles) throw new Error(remotePathError(path));
        return uploadPath(workspace, path, name);
      }
      return callIn(workspace, "/media", {
        method: "POST",
        body: url ? { url, name } : { dataBase64, mimeType, name },
      });
    }),
  );

  server.registerTool(
    "start_media_upload",
    {
      description:
        "Start a chunked upload for a large image or video (bigger than the 25 MB base64 limit). Returns uploadId and chunkBytes. Send chunks with append_media_upload, then finish_media_upload to get a mediaId.",
      inputSchema: {
        name: z.string().max(200).optional(),
        mimeType: z.string().optional().describe("e.g. video/mp4"),
        size: z.number().int().positive().optional().describe("Total bytes, if known"),
        workspace: workspaceArg,
      },
    },
    wrap(({ name, mimeType, size, workspace }) =>
      callIn(workspace, "/media/uploads", { method: "POST", body: { name, mimeType, size } }),
    ),
  );
  server.registerTool(
    "append_media_upload",
    {
      description:
        "Append a base64 chunk to a start_media_upload session. offset is the byte position of this chunk (0 for the first; then the running total received).",
      inputSchema: {
        uploadId: z.string().regex(/^upl_[a-f0-9]{24}$/),
        offset: z.number().int().nonnegative().optional(),
        dataBase64: z.string().describe("Chunk bytes, base64"),
        workspace: workspaceArg,
      },
    },
    wrap(({ uploadId, offset, dataBase64, workspace }) =>
      callIn(workspace, `/media/uploads/${uploadId}`, {
        method: "PUT",
        body: { offset, dataBase64 },
      }),
    ),
  );
  server.registerTool(
    "finish_media_upload",
    {
      description: "Finish a chunked upload and get the stored media item (mediaId).",
      inputSchema: { uploadId: z.string().regex(/^upl_[a-f0-9]{24}$/), workspace: workspaceArg },
    },
    wrap(({ uploadId, workspace }) =>
      callIn(workspace, `/media/uploads/${uploadId}/complete`, { method: "POST" }),
    ),
  );

  server.registerTool(
    "list_inbox",
    {
      description:
        "Posts, comments, replies and mentions from connected accounts, with any reply drafts. type=needs_reply lists what is waiting on an answer (other people's items without a sent reply; your own posts never count). Posts carry thread_count; use get_post_thread to read one.",
      inputSchema: {
        status: z.enum(["open", "replied", "done", "archived", "all"]).optional(),
        type: z.enum(["all", "post", "comment", "reply", "mention", "needs_reply"]).optional(),
        platform: z.enum(["facebook", "instagram", "x", "linkedin"]).optional(),
        accountId: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(500).optional(),
        workspace: workspaceArg,
      },
    },
    wrap(({ status, type, platform, accountId, limit, workspace }) =>
      callIn(workspace, `/inbox${q({ status, type, platform, accountId, limit })}`),
    ),
  );

  server.registerTool(
    "get_post_thread",
    {
      description:
        "A post with its comments and nested replies. inboxItemId may be the post or any comment or reply in its thread.",
      inputSchema: {
        inboxItemId: z.number().int().positive(),
        workspace: workspaceArg,
      },
    },
    wrap(({ inboxItemId, workspace }) => callIn(workspace, `/inbox/${inboxItemId}/thread`)),
  );

  server.registerTool(
    "draft_reply",
    {
      description:
        "Draft a reply to an inbox item. The user approves and sends it from the Inbox; you cannot send. For a LinkedIn Page inbox item you can mention Pages: call lookup_linkedin_mention, write the returned insertText in the reply text, and pass mentions: [{ text, urn }]. The result lists the stored mentions.",
      inputSchema: {
        inboxItemId: z.number().int().positive(),
        text: z.string().min(1).max(5000),
        tone: z.string().max(50).optional(),
        mentions: z
          .array(
            z.object({
              urn: z
                .string()
                .describe(
                  "LinkedIn Page URN from lookup_linkedin_mention, e.g. urn:li:organization:1063",
                ),
              text: z
                .string()
                .optional()
                .describe(
                  "The mention exactly as written in the text: the exact Page name, or @ followed by it (default @Name). Case sensitive.",
                ),
              name: z
                .string()
                .optional()
                .describe("The exact Page name (optional; must match the lookup)"),
              start: z
                .number()
                .int()
                .min(0)
                .optional()
                .describe(
                  "Offset of text in the variant/reply text (UTF-16), only needed when the same mention text appears more than once",
                ),
            }),
          )
          .max(20)
          .optional()
          .describe(
            "LinkedIn Page mentions in this text. Look each Page up first with lookup_linkedin_mention and write its insertText (e.g. @Cisco) in the text. Unified Social stores the mentions and formats them for LinkedIn when the post is published. Omit to keep stored mentions; [] removes them.",
          ),
        workspace: workspaceArg,
      },
    },
    wrap(({ inboxItemId, text, tone, mentions, workspace }) =>
      callIn(workspace, `/inbox/${inboxItemId}/reply-drafts`, {
        method: "POST",
        body: { text, tone, mentions },
      }),
    ),
  );

  server.registerTool(
    "get_analytics",
    {
      description: "Daily metric snapshots per connected account in a workspace.",
      inputSchema: {
        days: z.number().int().min(1).max(365).optional(),
        workspace: workspaceArg,
      },
    },
    wrap(({ days, workspace }) => callIn(workspace, `/analytics/summary${q({ days })}`)),
  );

  server.registerTool(
    "get_user_analytics",
    {
      description:
        'Analytics by user in a workspace: for each person, the posts they are responsible for (they approved them; approving applies publish now or schedule), with counts (approved, published, scheduled, failed, held, cancelled, created), publish now vs schedule, channel (dashboard / api / mcp), views, engagements, engagement rate, per-platform breakdown and top posts. Pass userId (or "unknown") for one person\'s posts. Read-only; needs the analytics.read capability (every role has it).',
      inputSchema: {
        days: z
          .number()
          .int()
          .min(1)
          .max(3650)
          .optional()
          .describe("Period in days ending now (default 30; 3650 = all time)"),
        userId: z
          .union([z.number().int().positive(), z.literal("unknown")])
          .optional()
          .describe("One user's detail (their posts); omit for the comparison across users"),
        workspace: workspaceArg,
      },
    },
    wrap(({ days, userId, workspace }) =>
      callIn(
        workspace,
        userId == null
          ? `/analytics/users${q({ days })}`
          : `/analytics/users/${encodeURIComponent(String(userId))}${q({ days })}`,
      ),
    ),
  );

  server.registerTool(
    "get_usage",
    {
      description:
        "Estimated month-to-date spend and the user's monthly cap for a paid provider: x (default) or brightdata. One cap per provider for the whole install, shared by all workspaces.",
      inputSchema: { provider: z.enum(["x", "brightdata"]).optional() },
    },
    wrap(({ provider } = {}) => call(`/usage${q({ provider })}`)),
  );

  server.registerTool(
    "brightdata_status",
    {
      description:
        "Bright Data (optional paid public-web data) status: whether the user turned it on, which platforms (TikTok, Reddit, LinkedIn, Facebook) are allowed, per-run record limits, the monthly cap and what is left. Read-only: only the user can turn it on or change it, in Settings.",
    },
    wrap(() => call("/settings/brightdata")),
  );

  server.registerTool(
    "list_brightdata_runs",
    {
      description:
        "Recent Bright Data collection runs (they finish in the background, usually within minutes) with status, record counts and cost. Filter by topicId or influencerId; active=true shows only runs still collecting.",
      inputSchema: {
        topicId: z.number().int().positive().optional(),
        influencerId: z.number().int().positive().optional(),
        active: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
        workspace: workspaceArg,
      },
    },
    wrap(({ topicId, influencerId, active, limit, workspace }) =>
      callIn(workspace, `/brightdata/runs${q({ topicId, influencerId, active, limit })}`),
    ),
  );

  // ---------- Trends & Influencers ----------
  const topicKind = z
    .enum(["trend", "influencer"])
    .optional()
    .describe("trend = Trends page topics (default); influencer = Influencers page subjects");

  server.registerTool(
    "list_topics",
    {
      description:
        "Topics (Trends) or subjects (Influencers) the user follows, with their search terms, which sources are on (Instagram hashtags: free; X search: billed, owner turns it on) and the estimated X cost per refresh.",
      inputSchema: { kind: topicKind, workspace: workspaceArg },
    },
    wrap(({ kind, workspace }) => callIn(workspace, `/topics${q({ kind })}`)),
  );

  server.registerTool(
    "add_topic",
    {
      description:
        "Follow a topic or hashtag. Instagram hashtag search (free) starts with the next refresh; X search (billed) stays off until the user turns it on in the app.",
      inputSchema: {
        name: z.string().min(1).max(120),
        keywords: z
          .array(z.string().max(120))
          .max(50)
          .optional()
          .describe("Extra terms or #hashtags (the first 5 terms are tracked)"),
        kind: topicKind,
        workspace: workspaceArg,
      },
    },
    wrap(({ name, keywords, kind, workspace }) =>
      callIn(workspace, "/topics", { method: "POST", body: { name, keywords, kind } }),
    ),
  );

  server.registerTool(
    "get_trends",
    {
      description:
        "Trending terms for a topic (volume, momentum vs. stored history, sparkline series), the top posts behind them, and saved content ideas. Read-only; data comes from the last refresh.",
      inputSchema: {
        topic: z.string().max(200).optional().describe("Topic name or id (default: the first)"),
        window: z.enum(["24h", "7d", "30d"]).optional(),
        workspace: workspaceArg,
      },
    },
    wrap(({ topic, window, workspace }) => callIn(workspace, `/trends${q({ topic, window })}`)),
  );

  server.registerTool(
    "refresh_topic",
    {
      description:
        "Refresh a topic (or influencer subject) now. Instagram is free (max 30 unique hashtags per 7 days per account); X and Bright Data (TikTok/Reddit posts) only run if the user turned them on for this topic, and count against their spending caps. At most once per 10 minutes; Bright Data at most once a day and its results arrive in the background (check list_brightdata_runs, then get_trends).",
      inputSchema: {
        topic: z.string().max(200).optional(),
        kind: topicKind,
        workspace: workspaceArg,
      },
    },
    wrap(({ topic, kind, workspace }) =>
      callIn(workspace, "/trends/refresh", { method: "POST", body: { topic, kind } }),
    ),
  );

  server.registerTool(
    "get_trend_suggestions",
    {
      description: "Saved content ideas for a topic (from the in-app AI, the user or agents).",
      inputSchema: { topic: z.string().max(200).optional(), workspace: workspaceArg },
    },
    wrap(({ topic, workspace }) => callIn(workspace, `/trends/ideas${q({ topic })}`)),
  );

  server.registerTool(
    "add_trend_suggestion",
    {
      description:
        "Save a content idea for a topic (write it yourself from get_trends). It shows on the Trends page; use add_suggestion_to_kanban to put it on the board.",
      inputSchema: {
        topic: z.string().max(200).optional(),
        term: z.string().max(200).optional().describe("Which trending term it rides on"),
        format: z.string().max(80).optional().describe("e.g. Instagram Reel, X thread"),
        title: z.string().min(1).max(200),
        hook: z.string().max(600).optional(),
        content: z.string().min(1).max(10000).describe("Full post text"),
        platforms: z
          .array(z.enum(["instagram", "x", "facebook", "linkedin", "tiktok", "reddit"]))
          .max(6)
          .optional(),
        workspace: workspaceArg,
      },
    },
    wrap(({ workspace, ...body }) => callIn(workspace, "/trends/ideas", { method: "POST", body })),
  );

  server.registerTool(
    "add_suggestion_to_kanban",
    {
      description:
        "Send a content idea to Publishing › AI Suggested (creates a 'suggested' post for the matching accounts). Nothing is published; the user reviews and approves it. Optional campaignIds adds the post to campaigns.",
      inputSchema: {
        ideaId: z.number().int().positive(),
        campaignIds: campaignIdsArg,
        workspace: workspaceArg,
      },
    },
    wrap(({ ideaId, campaignIds, workspace }) =>
      callIn(workspace, `/trends/ideas/${ideaId}/send`, {
        method: "POST",
        ...(campaignIds ? { body: { campaignIds } } : {}),
      }),
    ),
  );

  server.registerTool(
    "search_influencers",
    {
      description:
        "Creators for an influencer subject, ranked by relevance (share of recent posts on the subject + engagement rate). refresh=true searches now first (X search and Bright Data TikTok search only if the user turned them on for the subject; billed; Bright Data results arrive in the background). LinkedIn and Facebook creators can be tracked by link but not discovered.",
      inputSchema: {
        subject: z.string().max(200).optional(),
        platform: z.enum(["instagram", "x", "tiktok", "linkedin", "facebook"]).optional(),
        minFollowers: z.number().int().min(0).optional(),
        maxFollowers: z.number().int().min(0).optional(),
        refresh: z.boolean().optional(),
        workspace: workspaceArg,
      },
    },
    wrap(async ({ subject, platform, minFollowers, maxFollowers, refresh, workspace }) => {
      if (refresh)
        await callIn(workspace, "/influencers/search", { method: "POST", body: { subject } });
      return callIn(
        workspace,
        `/influencers${q({ subject, platform, minFollowers, maxFollowers })}`,
      );
    }),
  );

  server.registerTool(
    "save_influencer",
    {
      description:
        "Track a creator by @username or profile link. Instagram: free (Business and Creator accounts only). X: billed lookup, allowed for agents only when the subject has X turned on. TikTok, LinkedIn and Facebook (Page link) go through Bright Data: billed, public posts only, allowed for agents only when the user turned Bright Data on for the subject; posts arrive in the background.",
      inputSchema: {
        platform: z.enum(["instagram", "x", "tiktok", "linkedin", "facebook"]),
        handle: z.string().min(1).max(300),
        subject: z.string().max(200).optional().describe("Influencer subject to file them under"),
        workspace: workspaceArg,
      },
    },
    wrap(({ platform, handle, subject, workspace }) =>
      callIn(workspace, "/influencers", { method: "POST", body: { platform, handle, subject } }),
    ),
  );

  server.registerTool(
    "get_influencer",
    {
      description:
        "One creator's profile, recent posts (with stats and links) and any suggested engagement replies. refresh=true re-reads their posts first.",
      inputSchema: {
        id: z.number().int().positive(),
        refresh: z.boolean().optional(),
        workspace: workspaceArg,
      },
    },
    wrap(({ id, refresh, workspace }) =>
      refresh
        ? callIn(workspace, `/influencers/${id}/refresh`, { method: "POST" })
        : callIn(workspace, `/influencers/${id}`),
    ),
  );

  server.registerTool(
    "get_engagement_replies",
    {
      description:
        "Suggested engagement replies for a creator's recent posts (drafts only). Write new ones with draft_engagement_reply.",
      inputSchema: { influencerId: z.number().int().positive(), workspace: workspaceArg },
    },
    wrap(async ({ influencerId, workspace }) => {
      const d = await callIn(workspace, `/influencers/${influencerId}`);
      return d.recentPosts.map((p) => ({
        postId: p.id,
        url: p.url,
        text: p.text,
        suggestions: p.suggestions,
      }));
    }),
  );

  server.registerTool(
    "draft_engagement_reply",
    {
      description:
        "Save a suggested reply to a creator's post (postId from get_influencer). Draft only: nothing is posted.",
      inputSchema: {
        postId: z.number().int().positive(),
        text: z.string().min(1).max(5000),
        workspace: workspaceArg,
      },
    },
    wrap(({ postId, text, workspace }) =>
      callIn(workspace, `/influencer-posts/${postId}/replies`, { method: "POST", body: { text } }),
    ),
  );

  server.registerTool(
    "queue_engagement_reply",
    {
      description:
        "Queue a suggested reply: saves it as a draft in Publishing with a link (replyTo) to the creator's post. It is never sent automatically; the user replies from the platform.",
      inputSchema: {
        suggestionId: z.number().int().positive(),
        text: z.string().min(1).max(5000).optional().describe("Edited text (optional)"),
        campaignIds: campaignIdsArg,
        workspace: workspaceArg,
      },
    },
    wrap(({ suggestionId, text, campaignIds, workspace }) =>
      callIn(workspace, `/engagement-suggestions/${suggestionId}/queue`, {
        method: "POST",
        body: { ...(text ? { text } : {}), ...(campaignIds ? { campaignIds } : {}) },
      }),
    ),
  );

  return server;
}

/**
 * Run over stdio (for Claude Desktop, Cursor and other local MCP clients).
 * @param {{ baseUrl: string, token?: string, keys?: any }} opts see createApiClient
 */
export async function runStdio(opts) {
  // stdio runs on the same PC as Unified Social, so local media paths are read and uploaded here.
  const server = createMcpServer({ call: createApiClient(opts), localFiles: true });
  await server.connect(new StdioServerTransport());
  return server;
}

/**
 * Answer one Streamable HTTP request (POST /mcp) in stateless mode: a fresh server and transport
 * per request, JSON responses (no SSE stream), no session ids. The tools are the same as over
 * stdio and call the API with the caller's own workspace agent key, so the server-side guardrails
 * (read + draft only, one workspace) are identical. The caller (the Unified Social server) has
 * already checked the key.
 * `uploadUrl` (this listener's /v1/media/upload) is shown to agents as the curl way to upload files;
 * `credential` ("personal" for usp_ tokens, "agent" for agent keys) and `selfSignedCa` (LAN
 * listener's local CA) shape that hint.
 * @param {{ req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, body?: unknown, client: { baseUrl: string, token?: string, keys?: any, fetch?: typeof fetch }, uploadUrl?: string }} opts
 */
export async function handleStreamableHttp({
  req,
  res,
  body,
  client,
  uploadUrl,
  credential,
  selfSignedCa,
}) {
  const server = createMcpServer({
    call: createApiClient(client),
    uploadUrl,
    credential,
    selfSignedCa,
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
