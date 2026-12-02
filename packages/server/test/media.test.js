import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer, createServices } from "../src/index.js";
import {
  createMediaService,
  imageSize,
  isPublicAddress,
  sniffMime,
} from "../src/services/media.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { buildMp4 } from "../../../test-support/mp4.js";
import { on } from "../../../test-support/intercept.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createApiClient, createMcpServer } from "@unified-social/mcp";

const host = "127.0.0.1:4777";
const A = "https://api.x.com";
const WS = "x-unified-social-workspace";
const MAC_PATH = "/Users/alex/Pictures/launch-day.png";
let ctx, app, mock, svc, owner, agent, ids;

/** A real 3x2 PNG header (enough for sniffing + dimensions). */
const png = (w = 3, h = 2, extra = 64) => {
  const b = Buffer.alloc(33 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const jpeg = () => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1]);

const inject = (headers, method, url, payload, extra = {}) =>
  app.inject({ method, url, headers: { ...headers, ...(extra.headers ?? {}) }, payload });
const uploadRaw = (headers, data, type = "image/png", name = "pic.png") =>
  app.inject({
    method: "POST",
    url: `/v1/media/upload?name=${encodeURIComponent(name)}`,
    headers: { ...headers, "content-type": type },
    payload: data,
  });

function seedAccount(platform, externalId, handle, token, workspaceId = 1) {
  const appRow = svc.apps.row(platform === "x" ? "x" : platform);
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, workspace_id, meta, status) VALUES (?,?,?,?,?,?,?, '{}', 'connected')",
      )
      .run(
        platform,
        externalId,
        handle,
        handle,
        ctx.vault.put(token),
        appRow?.id ?? null,
        workspaceId,
      ).lastInsertRowid,
  );
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-media-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  ids = { x: seedAccount("x", "42", "AcmeDev", "XAT") };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("media helpers", () => {
  it("sniffs types and reads image sizes", () => {
    expect(sniffMime(png())).toBe("image/png");
    expect(sniffMime(jpeg())).toBe("image/jpeg");
    expect(sniffMime(Buffer.from("GIF89a\x03\x00\x02\x00\x00\x00\x00\x00"))).toBe("image/gif");
    expect(sniffMime(Buffer.from("%PDF-1.7"))).toBe(null);
    expect(imageSize(png(1200, 675), "image/png")).toEqual({ width: 1200, height: 675 });
  });
  it("isPublicAddress refuses loopback, private, link-local, CGNAT and metadata addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "192.168.1.40",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "fd00::1",
      "0.0.0.0",
    ])
      expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["93.184.216.34", "2606:4700::1111"])
      expect(isPublicAddress(ip), ip).toBe(true);
  });
});

describe("media store API", () => {
  it("uploads raw bytes, lists, describes and serves them (owner and agent)", async () => {
    const r = await uploadRaw(owner, png(1200, 675), "image/png", "launch-day.png");
    expect(r.statusCode).toBe(200);
    const item = r.json();
    expect(item).toMatchObject({
      type: "image",
      mimeType: "image/png",
      name: "launch-day.png",
      width: 1200,
      height: 675,
      source: "upload",
    });
    expect(item.mediaId).toMatch(/^med_[a-f0-9]{24}$/);
    const byAgent = await uploadRaw(agent, jpeg(), "image/jpeg", "../../evil name.jpg");
    expect(byAgent.statusCode).toBe(200);
    expect(byAgent.json().name).not.toMatch(/[\\/]/);
    expect((await inject(owner, "GET", "/v1/media")).json()).toHaveLength(2);
    expect((await inject(agent, "GET", `/v1/media/${item.mediaId}`)).json().missing).toBe(false);
    const content = await inject(owner, "GET", `/v1/media/${item.mediaId}/content`);
    expect(content.statusCode).toBe(200);
    expect(content.headers["content-type"]).toBe("image/png");
    expect(content.headers["x-content-type-options"]).toBe("nosniff");
    expect(content.rawPayload.equals(png(1200, 675))).toBe(true);
    // Files live in the data dir, named by id.
    expect(fs.existsSync(path.join(ctx.dataDir, "media", `${item.mediaId}.png`))).toBe(true);
    const audit = ctx.db
      .prepare("SELECT actor FROM audit_events WHERE action='media.upload'")
      .pluck()
      .all();
    expect(audit).toEqual(["user", "agent:mcp"]);
  });

  it("uploads base64 (data: URL prefix allowed) and refuses bad input", async () => {
    const ok = await inject(owner, "POST", "/v1/media", {
      dataBase64: `data:image/png;base64,${png().toString("base64")}`,
      mimeType: "image/png",
      name: "a.png",
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().source).toBe("upload");
    const lie = await inject(owner, "POST", "/v1/media", {
      dataBase64: png().toString("base64"),
      mimeType: "video/mp4",
    });
    expect(lie.statusCode).toBe(400);
    expect(lie.json().message).toMatch(/is a image\/png, not video\/mp4/);
    const pdf = await uploadRaw(owner, Buffer.from("%PDF-1.7 hello"), "application/octet-stream");
    expect(pdf.statusCode).toBe(400);
    const both = await inject(owner, "POST", "/v1/media", {
      dataBase64: "AAAA",
      url: "https://a.example/x.png",
    });
    expect(both.statusCode).toBe(400);
    const empty = await uploadRaw(owner, Buffer.alloc(0), "image/png");
    expect(empty.statusCode).toBe(400);
  });

  it("refuses images over 20 MB with 413", async () => {
    const big = Buffer.concat([png(), Buffer.alloc(20 * 1024 * 1024 + 1)]);
    const r = await uploadRaw(owner, big, "image/png");
    expect(r.statusCode).toBe(413);
    expect(r.json().error).toBe("media_too_large");
  });

  it("keeps workspaces apart", async () => {
    const ws2 = (await inject(owner, "POST", "/v1/workspaces", { name: "Client B" })).json();
    const item = (await uploadRaw(owner, png())).json();
    const other = { ...owner, [WS]: String(ws2.id) };
    expect((await inject(other, "GET", `/v1/media/${item.mediaId}`)).statusCode).toBe(404);
    expect((await inject(other, "GET", `/v1/media/${item.mediaId}/content`)).statusCode).toBe(404);
    expect((await inject(other, "GET", "/v1/media")).json()).toEqual([]);
    const draft = await inject(other, "POST", "/v1/posts", {
      content: "x",
      variants: [],
      media: [],
    });
    expect(draft.statusCode).toBeLessThan(500);
  });
});

describe("downloading a public URL (SSRF-guarded)", () => {
  const svcWith = (fetchImpl, addrs) =>
    createMediaService({
      db: ctx.db,
      dataDir: ctx.dataDir,
      audit: () => {},
      fetch: fetchImpl,
      lookup: async () => addrs,
    });
  const P = { kind: "owner", actor: "user" };

  it("downloads https media from a public host and stores it", async () => {
    const calls = [];
    const m = svcWith(
      async (url, init) => {
        calls.push({ url, redirect: init.redirect });
        return new Response(png(), { status: 200, headers: { "content-type": "image/png" } });
      },
      [{ address: "93.184.216.34" }],
    );
    const item = await m.fromUrl({ url: "https://cdn.example/a.png" }, P, 1);
    expect(item).toMatchObject({ type: "image", source: "url", name: "a.png" });
    expect(calls).toEqual([{ url: "https://cdn.example/a.png", redirect: "manual" }]);
  });

  it("refuses http, credentials, private targets and redirects into the LAN", async () => {
    const pub = [{ address: "93.184.216.34" }];
    const never = async () => {
      throw new Error("must not fetch");
    };
    await expect(
      svcWith(never, pub).fromUrl({ url: "http://cdn.example/a.png" }, P, 1),
    ).rejects.toThrow(/https/);
    await expect(
      svcWith(never, pub).fromUrl({ url: "https://u:p@cdn.example/a.png" }, P, 1),
    ).rejects.toThrow(/credentials/);
    await expect(
      svcWith(never, [{ address: "192.168.1.1" }]).fromUrl(
        { url: "https://router.example/a.png" },
        P,
        1,
      ),
    ).rejects.toThrow(/not a public/);
    await expect(
      svcWith(never, pub).fromUrl({ url: "https://169.254.169.254/latest" }, P, 1),
    ).rejects.toThrow(/not a public/);
    let n = 0;
    const redirector = async () => {
      n++;
      return new Response(null, {
        status: 302,
        headers: { location: "https://127.0.0.1/secret.png" },
      });
    };
    await expect(
      svcWith(redirector, pub).fromUrl({ url: "https://cdn.example/a.png" }, P, 1),
    ).rejects.toThrow(/not a public/);
    expect(n).toBe(1);
  });

  it("refuses non-media responses and oversize downloads", async () => {
    const pub = [{ address: "93.184.216.34" }];
    const html = svcWith(
      async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
      pub,
    );
    await expect(html.fromUrl({ url: "https://cdn.example/page" }, P, 1)).rejects.toThrow();
    const huge = svcWith(
      async () =>
        new Response(png(), {
          status: 200,
          headers: {
            "content-type": "video/mp4",
            "content-length": String(5 * 1024 * 1024 * 1024),
          },
        }),
      pub,
    );
    await expect(huge.fromUrl({ url: "https://cdn.example/v.mp4" }, P, 1)).rejects.toThrow(
      /too large/,
    );
  });
});

describe("posts reference uploads; paths that aren't on the PC are caught", () => {
  it("an agent attaching a path that isn't on this PC gets a clear 400 with the upload route", async () => {
    const r = await inject(agent, "POST", "/v1/posts", {
      content: "Acme skills",
      variants: [{ accountId: ids.x, media: [{ type: "image", path: MAC_PATH }] }],
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/not found on the PC running Unified Social/);
    expect(r.json().message).toMatch(/upload_media|\/v1\/media/);
    expect(r.json().message).toContain("launch-day.png");
  });

  it("an existing missing path is flagged (missing + validation) and blocks approval; Replace fixes it", async () => {
    // Like post #7: owner-saved (kept), but the file is on another computer.
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "Acme skills",
        variants: [
          { accountId: ids.x, media: [{ type: "image", path: MAC_PATH, altText: "Skills" }] },
        ],
      })
    ).json();
    const v = p.variants[0];
    expect(v.media[0]).toMatchObject({ path: MAC_PATH, missing: true });
    expect(v.validation.join(" ")).toMatch(/isn't on this PC: launch-day.png/);
    expect(
      (await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" })).statusCode,
    ).toBe(400);
    const up = (await uploadRaw(owner, png(), "image/png", "launch-day.png")).json();
    const fixed = await inject(owner, "PATCH", `/v1/posts/${p.id}`, {
      variants: [
        {
          accountId: ids.x,
          text: "Acme skills",
          media: [{ type: "image", mediaId: up.mediaId, altText: "Skills" }],
        },
      ],
    });
    expect(fixed.statusCode).toBe(200);
    expect(fixed.json().variants[0].media[0]).toMatchObject({
      type: "image",
      mediaId: up.mediaId,
      name: "launch-day.png",
      altText: "Skills",
      missing: false,
    });
    expect(fixed.json().variants[0].validation).toEqual([]);
    expect(
      (await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" })).statusCode,
    ).toBe(200);
  });

  it("an unknown or other-workspace mediaId is refused", async () => {
    const r = await inject(agent, "POST", "/v1/posts", {
      content: "x",
      variants: [
        { accountId: ids.x, media: [{ type: "image", mediaId: "med_" + "0".repeat(24) }] },
      ],
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/med_0+/);
  });

  it("GET echoes read-only fields that PATCH accepts back unchanged (round-trip)", async () => {
    const up = (await uploadRaw(agent, png())).json();
    const p = (
      await inject(agent, "POST", "/v1/posts", {
        content: "Main",
        variants: [
          { accountId: ids.x, text: "X version", media: [{ type: "image", mediaId: up.mediaId }] },
        ],
      })
    ).json();
    const again = await inject(agent, "PATCH", `/v1/posts/${p.id}`, {
      variants: p.variants.map((v) => ({ accountId: v.accountId, text: v.text, media: v.media })),
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().variants[0].text).toBe("X version");
    expect(again.json().variants[0].media[0].mediaId).toBe(up.mediaId);
  });

  it("publishing uploads the stored file to X; a file removed from disk fails clearly", async () => {
    const up = (await uploadRaw(owner, png())).json();
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "With image",
        variants: [{ accountId: ids.x, media: [{ type: "image", mediaId: up.mediaId }] }],
      })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const init = on(mock, A, "POST", "/2/media/upload/initialize", 200, { data: { id: "55" } });
    on(mock, A, "POST", "/2/media/upload/55/append", 200, {});
    on(mock, A, "POST", "/2/media/upload/55/finalize", 200, { data: { id: "55" } });
    const tw = on(mock, A, "POST", "/2/tweets", 201, { data: { id: "9" } });
    const res = (await inject(owner, "POST", `/v1/posts/${p.id}/publish-now`)).json();
    expect(res.post.status).toBe("published");
    expect(init[0].body).toMatchObject({ media_type: "image/png", total_bytes: png().length });
    expect(tw[0].body.media).toEqual({ media_ids: ["55"] });

    const up2 = (await uploadRaw(owner, png())).json();
    const p2 = (
      await inject(owner, "POST", "/v1/posts", {
        content: "Gone",
        variants: [{ accountId: ids.x, media: [{ type: "image", mediaId: up2.mediaId }] }],
      })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p2.id}/approve`, { publish: "hold" });
    fs.rmSync(path.join(ctx.dataDir, "media", `${up2.mediaId}.png`));
    const r2 = await inject(owner, "POST", `/v1/posts/${p2.id}/publish-now`);
    const out = r2.json();
    expect(out.post.status).toBe("failed");
    expect(out.results[0]).toMatchObject({ kind: "invalid" });
    expect(out.post.variants[0].lastError).toMatch(/Media missing on this PC: pic.png/);
    expect(out.post.variants[0].media[0].missing).toBe(true);
  });
});

describe("uploads from paired LAN devices and agent keys over the network", () => {
  it("a paired device and an agent key can upload over the LAN listener", async () => {
    const lanSvc = createServices({ ctx, port: 4777 });
    lanSvc.network.names = () => ({
      dns: ["my-pc", "localhost"],
      ips: ["192.168.1.40", "127.0.0.1"],
      lanIps: ["192.168.1.40"],
      hostnames: ["my-pc"],
    });
    const local = await buildServer({ ctx, services: lanSvc });
    const lan = await buildServer({ ctx, services: lanSvc, lanListener: true });
    try {
      const { code } = (
        await local.inject({ method: "POST", url: "/v1/network/pairing-codes", headers: owner })
      ).json();
      const lanReq = (opts) =>
        lan.inject({
          remoteAddress: "192.168.1.50",
          ...opts,
          headers: { host: "192.168.1.40:4780", ...opts.headers },
        });
      const { token } = (
        await lanReq({ method: "POST", url: "/v1/pairing/claim", payload: { code, name: "Mac" } })
      ).json();
      for (const tok of [token, ctx.config.agentToken]) {
        const r = await lanReq({
          method: "POST",
          url: "/v1/media/upload?name=from-mac.png",
          headers: { authorization: `Bearer ${tok}`, "content-type": "image/png" },
          payload: png(),
        });
        expect(r.statusCode).toBe(200);
        const back = await lanReq({
          method: "GET",
          url: `/v1/media/${r.json().mediaId}/content`,
          headers: { authorization: `Bearer ${tok}` },
        });
        expect(back.statusCode).toBe(200);
      }
    } finally {
      await lan.close();
      await local.close();
    }
  });
});

describe("MCP end to end (agent key against the real API)", () => {
  /** An MCP server whose API client talks to this app via inject. */
  const mcp = async ({ localFiles }) => {
    const fetchViaInject = async (url, init) => {
      const u = new URL(url);
      const r = await app.inject({
        method: init.method,
        url: u.pathname + u.search,
        headers: { host, ...init.headers },
        payload: init.body,
      });
      return new Response(r.rawPayload, { status: r.statusCode, headers: r.headers });
    };
    const call = createApiClient({
      baseUrl: "http://127.0.0.1:4777",
      token: ctx.config.agentToken,
      fetch: fetchViaInject,
    });
    const server = createMcpServer({
      call,
      localFiles,
      uploadUrl: "http://192.168.1.40:4780/v1/media/upload",
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };
  const json = (r) => JSON.parse(r.content[0].text);

  it("stdio: a local file is uploaded, attached by mediaId, and tailored text round-trips", async () => {
    const li = seedAccount("linkedin", "urn:li:organization:1", "acme-dev", "LIT");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-mcp-file-"));
    const file = path.join(dir, "launch-day.png");
    fs.writeFileSync(file, png(1200, 675));
    const client = await mcp({ localFiles: true });
    const created = await client.callTool({
      name: "propose_post",
      arguments: {
        content: "Long LinkedIn copy",
        variants: [
          { accountId: li, media: [{ type: "image", path: file }] },
          { accountId: ids.x, text: "Short X copy", media: [{ type: "image", path: file }] },
        ],
      },
    });
    expect(created.isError).toBeFalsy();
    const post = json(created);
    const [vLi, vX] = post.variants;
    expect(vLi.media[0]).toMatchObject({
      type: "image",
      name: "launch-day.png",
      missing: false,
    });
    expect(vX.media[0].mediaId).toBe(vLi.media[0].mediaId);
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM media_files").get().n).toBe(1);
    // The UI-side fix: edit only the X version; the agent then reads it back.
    await inject(owner, "PATCH", `/v1/posts/${post.id}`, {
      variants: [
        {
          accountId: li,
          text: "Long LinkedIn copy",
          media: [{ type: "image", mediaId: vLi.media[0].mediaId }],
        },
        {
          accountId: ids.x,
          text: "Edited X copy",
          media: [{ type: "image", mediaId: vLi.media[0].mediaId }],
        },
      ],
    });
    const read = json(await client.callTool({ name: "get_post", arguments: { id: post.id } }));
    expect(read.variants.map((v) => v.text)).toEqual(["Long LinkedIn copy", "Edited X copy"]);
    // ...and update_draft with the variants it read keeps both versions and the media.
    const upd = await client.callTool({
      name: "update_draft",
      arguments: {
        id: post.id,
        variants: read.variants.map((v) => ({
          accountId: v.accountId,
          text: v.accountId === ids.x ? "Agent X copy" : v.text,
          media: v.media.map(({ type, mediaId }) => ({ type, mediaId })),
        })),
      },
    });
    expect(upd.isError).toBeFalsy();
    expect(json(upd).variants.map((v) => [v.text, v.media[0].mediaId])).toEqual([
      ["Long LinkedIn copy", vLi.media[0].mediaId],
      ["Agent X copy", vLi.media[0].mediaId],
    ]);
  });

  it("HTTP: a Mac path is refused before anything is drafted; upload_media base64 works", async () => {
    const client = await mcp({ localFiles: false });
    const r = await client.callTool({
      name: "propose_post",
      arguments: {
        content: "Acme skills",
        variants: [{ accountId: ids.x, media: [{ type: "image", path: MAC_PATH }] }],
      },
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/upload_media/);
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM posts").get().n).toBe(0);
    const up = json(
      await client.callTool({
        name: "upload_media",
        arguments: { dataBase64: png().toString("base64"), mimeType: "image/png", name: "s.png" },
      }),
    );
    expect(up.mediaId).toMatch(/^med_/);
    const ok = await client.callTool({
      name: "propose_post",
      arguments: {
        content: "Acme skills",
        variants: [{ accountId: ids.x, media: [{ type: "image", mediaId: up.mediaId }] }],
      },
    });
    expect(ok.isError).toBeFalsy();
    expect(json(ok).variants[0].validation).toEqual([]);
  });
});

describe("media limits and chunked upload", () => {
  it("reports the default 4 GB video cap", async () => {
    const r = await inject(owner, "GET", "/v1/media/limits");
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.maxImageBytes).toBe(20 * 1024 * 1024);
    expect(j.maxVideoBytes).toBe(4 * 1024 * 1024 * 1024);
    expect(j.maxBase64Bytes).toBe(25 * 1024 * 1024);
    expect(j.chunkBytes).toBe(8 * 1024 * 1024);
  });

  it("stores video duration and dimensions from a streamed MP4 upload", async () => {
    const data = buildMp4({ width: 1080, height: 1920, durationMs: 30_000 });
    const r = await uploadRaw(owner, data, "video/mp4", "short.mp4");
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.type).toBe("video");
    expect(j.width).toBe(1080);
    expect(j.height).toBe(1920);
    expect(j.durationMs).toBe(30_000);
  });

  it("accepts a chunked PNG upload and returns a mediaId", async () => {
    const data = png(8, 6);
    const start = await app.inject({
      method: "POST",
      url: "/v1/media/uploads",
      headers: { ...owner, "content-type": "application/json" },
      payload: { name: "pic.png", mimeType: "image/png", size: data.length },
    });
    expect(start.statusCode).toBe(200);
    const { uploadId } = start.json();
    expect(uploadId).toMatch(/^upl_[a-f0-9]{24}$/);
    const mid = Math.ceil(data.length / 2);
    const a = await app.inject({
      method: "PUT",
      url: `/v1/media/uploads/${uploadId}?offset=0`,
      headers: { ...owner, "content-type": "application/octet-stream" },
      payload: data.subarray(0, mid),
    });
    expect(a.statusCode).toBe(200);
    expect(a.json().received).toBe(mid);
    const b = await app.inject({
      method: "PUT",
      url: `/v1/media/uploads/${uploadId}`,
      headers: { ...owner, "content-type": "application/json" },
      payload: { offset: mid, dataBase64: data.subarray(mid).toString("base64") },
    });
    expect(b.statusCode).toBe(200);
    expect(b.json().complete).toBe(true);
    const done = await app.inject({
      method: "POST",
      url: `/v1/media/uploads/${uploadId}/complete`,
      headers: owner,
    });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ type: "image", width: 8, height: 6, name: "pic.png" });
    expect(done.json().mediaId).toMatch(/^med_/);
  });
});
