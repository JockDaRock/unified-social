import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { buildMp4 } from "../../../test-support/mp4.js";

const host = "127.0.0.1:4777";
const API = "https://open.tiktokapis.com";
const OAUTH = "https://open.tiktokapis.com";
let ctx, app, mock, owner, agent, svc, accountId;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-tt-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("tiktok", { clientId: "aw12345678", clientSecret: "TTSECRET" });
  const future = new Date(Date.now() + 3600_000).toISOString();
  accountId = Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,'connected')",
      )
      .run(
        "tiktok",
        "openid1",
        "alex",
        "Alex Rivera",
        ctx.vault.put("TTAT"),
        ctx.vault.put("TTRT"),
        future,
        svc.apps.row("tiktok").id, // tiktok is a legacy developer_apps platform
        1,
        "tiktok",
        JSON.stringify({ openId: "openid1" }),
      ).lastInsertRowid,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });

describe("TikTok OAuth and inbox publish", () => {
  it("starts a 127.0.0.1 Desktop Login Kit flow with PKCE", async () => {
    const start = (await inject(owner, "POST", "/v1/oauth/tiktok/start")).json();
    const au = new URL(start.authorizeUrl);
    expect(au.searchParams.get("redirect_uri")).toBe(
      "http://127.0.0.1:4777/v1/oauth/tiktok/callback",
    );
    expect(au.searchParams.get("code_challenge_method")).toBe("S256");
    expect(au.searchParams.get("client_key")).toBe("aw12345678");
    on(mock, OAUTH, "POST", "/v2/oauth/token/", 200, {
      access_token: "NEWAT",
      refresh_token: "NEWRT",
      expires_in: 3600,
      open_id: "openid2",
      scope: "user.info.basic,video.upload,video.list",
    });
    on(mock, API, "GET", "/v2/user/info/", 200, {
      data: { user: { open_id: "openid2", display_name: "Alex", username: "alextt" } },
    });
    const cb = await app.inject({
      url: `/v1/oauth/tiktok/callback?code=CODE&state=${au.searchParams.get("state")}`,
      headers: { host },
    });
    expect(cb.statusCode).toBe(302);
    const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
    const conn = (
      await inject(owner, "POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] })
    ).json();
    expect(conn.accounts[0].handle).toBe("alextt");
    expect(conn.accounts[0].platform).toBe("tiktok");
  });

  it("publishes as an inbox draft and keeps comments behind the Business API flag", async () => {
    const bytes = buildMp4({ width: 1080, height: 1920, durationMs: 12_000 });
    const up = await app.inject({
      method: "POST",
      url: "/v1/media/upload?name=clip.mp4",
      headers: { ...owner, "content-type": "video/mp4" },
      payload: bytes,
    });
    expect([200, 201]).toContain(up.statusCode);
    const media = up.json();
    const draft = await inject(agent, "POST", "/v1/posts", {
      content: "Finish this in TikTok",
      variants: [{ accountId, media: [{ type: "video", mediaId: media.mediaId }] }],
    });
    expect(draft.statusCode).toBe(201);
    const post = draft.json();
    on(mock, API, "POST", "/v2/post/publish/inbox/video/init/", 200, {
      data: { publish_id: "pub_99", upload_url: "https://open.tiktokapis.com/v2/upload/u99" },
    });
    on(mock, API, "PUT", "/v2/upload/u99", 200, {});
    const published = await inject(owner, "POST", `/v1/posts/${post.id}/approve`, {
      publish: "now",
    });
    expect(published.statusCode).toBe(200);
    const got = (await inject(owner, "GET", `/v1/posts/${post.id}`)).json();
    expect(got.status).toBe("published");
    expect(got.variants[0].status).toBe("inbox");
    expect(got.variants[0].publication.external_post_id).toBe("pub_99");

    const accounts = (await inject(owner, "GET", "/v1/accounts")).json();
    const acc = (Array.isArray(accounts) ? accounts : accounts.accounts).find(
      (a) => a.id === accountId,
    );
    expect(acc.tiktokBusinessApi).toBe(false);

    on(mock, API, "POST", "/v2/video/list/", 200, { data: { videos: [] } });
    const sync = await inject(owner, "POST", "/v1/sync", { kind: "inbox", accountId });
    expect(sync.statusCode).toBe(200);
    const result = sync.json().results.find((r) => r.kind === "inbox");
    expect(result.skipped?.[0]?.kind ?? result.skipped?.[0]).toBeTruthy();
  });
});
