// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../src/App.jsx";
import { demoStore } from "../src/state/demo-store.js";
import { mediaIssues, cleanMedia, mediaDiffers } from "../src/lib/media.js";

const SETTINGS = {
  demoMode: false,
  timezone: "America/Chicago",
  ownerName: "",
  workspaceName: "",
  missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
  spendCaps: { x: { monthlyUsd: 5 } },
};
const LI = {
  id: 13,
  platform: "linkedin",
  handle: "devnet",
  displayName: "DevNet",
  status: "connected",
};
const X = {
  id: 14,
  platform: "x",
  handle: "AcmeDev",
  displayName: "Acme Dev",
  status: "connected",
};
const MAC_PATH = "/Users/alex/Pictures/launch-day.png";
const MAIN = `Long LinkedIn copy. ${"More detail about the skills. ".repeat(30)}`;
const X_TEXT = "Short X copy about Acme skills #Dev";
const missing = { type: "image", path: MAC_PATH, altText: "Acme skills", missing: true };
const POST7 = () => ({
  id: 7,
  status: "draft",
  origin: "agent:mcp",
  content: MAIN,
  scheduled_at: null,
  updated_at: "2026-10-28T05:00:00Z",
  variants: [
    {
      id: 13,
      accountId: 13,
      platform: "linkedin",
      text: MAIN,
      media: [missing],
      validation: ["Media file isn’t on this PC"],
      status: "pending",
    },
    {
      id: 14,
      accountId: 14,
      platform: "x",
      text: X_TEXT,
      media: [missing],
      validation: ["Media file isn’t on this PC"],
      status: "pending",
    },
  ],
});

let state, calls;
const routesExtra = {};
let upId = "a";
function routes(path, method) {
  if (method === "POST" && path.startsWith("/media/upload"))
    return {
      mediaId: "med_" + upId.repeat(24),
      type: "image",
      mimeType: "image/png",
      name: "launch-day.png",
      size: 1234,
    };
  if (method !== "GET") return {};
  if (path === "/workspaces") return [{ id: 1, name: "Default", color: "#7c5cff" }];
  if (path === "/settings") return SETTINGS;
  if (path === "/accounts") return [LI, X];
  if (path === "/setup/status") return { firstRun: false, platforms: [], ai: { enabled: false } };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/posts") return state.posts;
  if (path === "/posts/7") return state.posts[0];
  if (routesExtra[path]) return routesExtra[path]();
  return {};
}

beforeEach(() => {
  state = { posts: [POST7()] };
  calls = [];
  localStorage.clear();
  sessionStorage.setItem("unified-social.token", "test-token");
  demoStore.reset();
  globalThis.URL.createObjectURL = vi.fn(() => "blob:thumb");
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "");
    const method = opts.method ?? "GET";
    calls.push({ path, method, body: opts.body, headers: opts.headers });
    if (path.endsWith("/content")) return new Response("png", { status: 200 });
    return new Response(JSON.stringify(routes(path, method)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  window.location.hash = "";
  for (const k of Object.keys(routesExtra)) delete routesExtra[k];
});
const open7 = async () => {
  window.location.hash = "#/publishing/post/7";
  render(<App />);
  await screen.findByTestId("content-tabs");
};
const patchBody = async () => {
  fireEvent.click(screen.getByTestId("save-draft"));
  await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
  return JSON.parse(calls.find((c) => c.method === "PATCH").body);
};

describe("Edit post: per-platform text", () => {
  it("has a tab per platform; the X tab edits the tailored X version with its own counter", async () => {
    await open7();
    expect(screen.getByTestId("ctab-all")).toBeTruthy();
    expect(screen.getByTestId("ctab-linkedin")).toBeTruthy();
    expect(screen.getByTestId("ctab-x").textContent).toMatch(/custom/);
    fireEvent.click(screen.getByTestId("ctab-x"));
    const xBox = screen.getByTestId("post-content-x");
    expect(xBox.value).toBe(X_TEXT);
    expect(screen.getByTestId("version-count-x").textContent).toBe(`${X_TEXT.length}/280`);
    fireEvent.change(xBox, { target: { value: "Edited X copy" } });
    expect(screen.getByTestId("version-count-x").textContent).toBe("13/280");
    const body = await patchBody();
    const byAcc = Object.fromEntries(body.variants.map((v) => [v.accountId, v.text]));
    expect(byAcc[14]).toBe("Edited X copy");
    expect(byAcc[13]).toBe(MAIN);
    expect(body.content).toBe(MAIN);
  });

  it("the main text edits every untailored platform; Tailor and revert work", async () => {
    await open7();
    fireEvent.click(screen.getByTestId("ctab-linkedin"));
    expect(screen.getByTestId("ctab-linkedin").textContent).not.toMatch(/custom/);
    fireEvent.click(screen.getByTestId("tailor-linkedin"));
    expect(screen.getByTestId("ctab-linkedin").textContent).toMatch(/custom/);
    fireEvent.change(screen.getByTestId("post-content-linkedin"), { target: { value: "LI only" } });
    fireEvent.click(screen.getByTestId("ctab-x"));
    fireEvent.click(screen.getByTestId("revert-x"));
    expect(screen.getByTestId("post-content-x").value).toBe(MAIN);
    fireEvent.click(screen.getByTestId("ctab-all"));
    fireEvent.change(screen.getByTestId("post-content"), { target: { value: "New main" } });
    const body = await patchBody();
    const byAcc = Object.fromEntries(body.variants.map((v) => [v.accountId, v.text]));
    expect(byAcc).toEqual({ 13: "LI only", 14: "New main" });
  });

  it("clicking a counter opens that platform; over-limit X links to its version", async () => {
    state.posts[0].variants[1].text = MAIN; // untailored, over 280
    await open7();
    expect(screen.getByTestId("ctab-x").className).toMatch(/over/);
    fireEvent.click(screen.getByTestId("edit-x-version"));
    expect(screen.getByTestId("post-content-x")).toBeTruthy();
    fireEvent.click(screen.getByTestId("count-linkedin"));
    expect(screen.getByTestId("post-content-linkedin")).toBeTruthy();
  });
});

describe("Edit post: text without confusion (one box for one platform, Customize for 2+)", () => {
  const xOnly = (content, xText) => ({
    ...POST7(),
    id: 8,
    content,
    variants: [{ ...POST7().variants[1], text: xText, media: [], validation: [] }],
  });
  const openPost = async (id) => {
    window.location.hash = `#/publishing/post/${id}`;
    render(<App />);
    await screen.findByTestId("post-content");
  };
  const toastText = async (re) =>
    (await screen.findAllByText(re, undefined, { timeout: 2000 }))[0].textContent;

  it("one platform: a single box (no tabs) showing what it publishes, even for X-only text", async () => {
    // The reported case: the text was typed only in the X tab, the main text stayed empty.
    state.posts = [xOnly(" ", "some text here")];
    routesExtra["/posts/8"] = () => state.posts[0];
    await openPost(8);
    expect(screen.queryByTestId("content-tabs")).toBeNull();
    const box = screen.getByTestId("post-content");
    expect(box.value).toBe("some text here");
    expect(screen.getByTestId("single-count").textContent).toBe("14/280");
    expect(screen.queryByTestId("text-issue")).toBeNull();
    fireEvent.click(screen.getByTestId("save-draft"));
    expect(await toastText(/^Saved$/)).toBe("Saved");
    expect(screen.queryByText(/Write some content first/)).toBeNull();
  });

  it("new post, X only: one box; typing there is the post text and it saves", async () => {
    window.location.hash = "#/publishing/new";
    render(<App />);
    await screen.findByTestId("content-tabs");
    fireEvent.click(screen.getByTestId("plat-linkedin"));
    expect(screen.queryByTestId("content-tabs")).toBeNull();
    fireEvent.change(screen.getByTestId("post-content"), { target: { value: "some text here" } });
    expect(screen.getByTestId("single-count").textContent).toBe("14/280");
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === "/posts")).toBe(true),
    );
    const body = JSON.parse(calls.find((c) => c.method === "POST" && c.path === "/posts").body);
    expect(body.content).toBe("some text here");
    expect(body.variants).toEqual([
      expect.objectContaining({ accountId: 14, text: "some text here" }),
    ]);
  });

  it("one platform: typing replaces that platform's text (no hidden second version)", async () => {
    state.posts = [xOnly("old main", "old X")];
    routesExtra["/posts/8"] = () => state.posts[0];
    await openPost(8);
    fireEvent.change(screen.getByTestId("post-content"), { target: { value: "new text" } });
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = JSON.parse(calls.find((c) => c.method === "PATCH").body);
    expect(body.content).toBe("new text");
    expect(body.variants[0].text).toBe("new text");
  });

  it("two platforms: a platform tab is read-only until Customize; plain labels", async () => {
    await open7();
    expect(screen.getByTestId("ctab-all").textContent).toBe("Text for all platforms");
    fireEvent.click(screen.getByTestId("ctab-linkedin"));
    const li = screen.getByTestId("post-content-linkedin");
    expect(li.readOnly).toBe(true);
    expect(li.value).toBe(MAIN);
    fireEvent.click(screen.getByTestId("tailor-linkedin"));
    expect(screen.getByTestId("post-content-linkedin").readOnly).toBe(false);
    expect(screen.getByText(/replaces the text/).textContent).toMatch(/for all platforms/);
  });

  it("two platforms, only X customized and the shared text empty: says exactly what's missing", async () => {
    window.location.hash = "#/publishing/new";
    render(<App />);
    await screen.findByTestId("content-tabs");
    fireEvent.click(screen.getByTestId("ctab-x"));
    fireEvent.click(screen.getByTestId("tailor-x"));
    fireEvent.change(screen.getByTestId("post-content-x"), { target: { value: "some text here" } });
    const msg = "Add text for LinkedIn (or fill in the text for all platforms).";
    expect(screen.getByTestId("text-issue").textContent).toBe(msg);
    fireEvent.click(screen.getByTestId("save-draft"));
    expect(await toastText(/Add text for LinkedIn/)).toMatch(/fill in the text for all platforms/);
    expect(calls.some((c) => c.method === "POST" && c.path === "/posts")).toBe(false);
    // Filling in the text for all platforms fixes it.
    fireEvent.click(screen.getByTestId("ctab-all"));
    fireEvent.change(screen.getByTestId("post-content"), { target: { value: "For LinkedIn" } });
    expect(screen.queryByTestId("text-issue")).toBeNull();
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === "/posts")).toBe(true),
    );
    const body = JSON.parse(calls.find((c) => c.method === "POST" && c.path === "/posts").body);
    const byAcc = Object.fromEntries(body.variants.map((v) => [v.accountId, v.text]));
    expect(byAcc).toEqual({ 13: "For LinkedIn", 14: "some text here" });
    expect(body.content).toBe("For LinkedIn");
  });

  it("two platforms, each customized and no shared text: saves (shared text not required)", async () => {
    window.location.hash = "#/publishing/new";
    render(<App />);
    await screen.findByTestId("content-tabs");
    for (const [k, v] of [
      ["linkedin", "LI words"],
      ["x", "X words"],
    ]) {
      fireEvent.click(screen.getByTestId(`ctab-${k}`));
      fireEvent.click(screen.getByTestId(`tailor-${k}`));
      fireEvent.change(screen.getByTestId(`post-content-${k}`), { target: { value: v } });
    }
    expect(screen.queryByTestId("text-issue")).toBeNull();
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === "/posts")).toBe(true),
    );
    const body = JSON.parse(calls.find((c) => c.method === "POST" && c.path === "/posts").body);
    expect(body.content).toBe("LI words");
    expect(Object.fromEntries(body.variants.map((v) => [v.accountId, v.text]))).toEqual({
      13: "LI words",
      14: "X words",
    });
  });
});

describe("Edit post: media", () => {
  it("shows the missing-media state for a path on another computer, and Replace uploads", async () => {
    await open7();
    expect(screen.getByTestId("media-missing").textContent).toMatch(/isn’t on this PC/);
    expect(screen.getByTestId("media-missing-0").textContent).toMatch(/Media missing/);
    expect(screen.getByTestId("preview-missing-0")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ctab-x"));
    expect(screen.getByTestId("preview-missing-0")).toBeTruthy(); // X preview shows it too
    fireEvent.click(screen.getByTestId("media-missing-0").querySelector("button"));
    const file = new File(["png"], "launch-day.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("media-file"), { target: { files: [file] } });
    await waitFor(() => expect(screen.queryByTestId("media-missing")).toBeNull());
    const up = calls.find((c) => c.path.startsWith("/media/upload"));
    expect(up.path).toBe("/media/upload?name=launch-day.png");
    expect(up.headers["content-type"]).toBe("image/png");
    expect(up.headers.authorization).toBe("Bearer test-token");
    expect(up.body).toBe(file);
    const body = await patchBody();
    for (const v of body.variants)
      expect(v.media).toEqual([
        { type: "image", mediaId: "med_" + "a".repeat(24), altText: "Acme skills" },
      ]);
  });

  it("the Upload button and drag-and-drop add uploaded thumbnails", async () => {
    state.posts[0].variants.forEach((v) => (v.media = []));
    upId = "b"; // a fresh id: thumbnails are cached per mediaId for the tab
    await open7();
    expect(screen.getByTestId("media-upload")).toBeTruthy();
    const drop = screen.getByTestId("media-drop");
    fireEvent.dragOver(drop, { dataTransfer: { files: [] } });
    expect(drop.className).toMatch(/drag/);
    const file = new File(["png"], "a.png", { type: "image/png" });
    fireEvent.drop(drop, { dataTransfer: { files: [file] } });
    await screen.findByTestId("media-item-0");
    await waitFor(() =>
      expect(screen.getByTestId("media-item-0").querySelector("img")).toBeTruthy(),
    );
    expect(screen.getByTestId("media-item-0").querySelector("img").src).toBe("blob:thumb");
    expect(calls.some((c) => /^\/media\/med_b{24}\/content$/.test(c.path))).toBe(true);
  });

  it("refuses unsupported file types before uploading", async () => {
    await open7();
    const bad = new File(["x"], "notes.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("media-file"), { target: { files: [bad] } });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.some((c) => c.path.startsWith("/media/upload"))).toBe(false);
  });
});

describe("media helpers", () => {
  it("per-platform media issues", () => {
    const img = (x = {}) => ({ type: "image", mediaId: "m", ...x });
    expect(mediaIssues("x", [img(), img(), img(), img(), img()])).toContain(
      "X posts carry at most 4 media items.",
    );
    expect(mediaIssues("x", [img({ size: 6 * 1024 * 1024 })])[0]).toMatch(/5 MB/);
    expect(mediaIssues("x", [img({ size: 6 * 1024 * 1024, mimeType: "image/gif" })])).toEqual([]);
    expect(mediaIssues("facebook", [{ type: "video", url: "https://c/v.mp4" }])).toEqual([]);
    expect(
      mediaIssues("facebook", [
        { type: "video", url: "https://c/a.mp4" },
        { type: "video", url: "https://c/b.mp4" },
      ]),
    ).toEqual(["Facebook takes one video per post."]);
    expect(mediaIssues("facebook", [{ type: "video", url: "https://c/a.mp4" }, img()])).toEqual([
      "A Facebook video post can’t also carry photos.",
    ]);
    expect(mediaIssues("instagram", [img()])[0]).toMatch(/public https/);
    expect(mediaIssues("facebook", [{ type: "video", mediaId: "v" }])).toEqual([]);
    expect(mediaIssues("linkedin", [img(), { type: "video", mediaId: "v" }])[0]).toMatch(
      /not both/,
    );
    expect(mediaIssues("linkedin", [{ ...img(), missing: true }])[0]).toMatch(/on this PC/);
  });
  it("cleanMedia drops read-only fields; mediaDiffers spots differing variants", () => {
    expect(cleanMedia({ type: "image", mediaId: "m", name: "a", size: 1, missing: false })).toEqual(
      {
        type: "image",
        mediaId: "m",
      },
    );
    expect(cleanMedia({ type: "image", path: "/a.png", missing: true })).toEqual({
      type: "image",
      path: "/a.png",
    });
    expect(mediaDiffers([{ media: [] }, { media: [] }])).toBe(false);
    expect(
      mediaDiffers([{ media: [] }, { media: [{ type: "image", url: "https://a/b.png" }] }]),
    ).toBe(true);
  });
});
