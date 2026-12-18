import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer, createApiClient } from "../src/index.js";

async function connect(call) {
  const server = createMcpServer({ call });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

describe("mcp", () => {
  it("exposes the scaffold tools", async () => {
    const client = await connect(async () => ({}));
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_suggestion_to_kanban",
      "add_topic",
      "add_trend_suggestion",
      "append_media_upload",
      "brightdata_status",
      "create_campaign",
      "create_post_draft",
      "draft_engagement_reply",
      "draft_reply",
      "finish_media_upload",
      "get_analytics",
      "get_campaign",
      "get_engagement_replies",
      "get_influencer",
      "get_post",
      "get_post_thread",
      "get_tiktok_creator_info",
      "get_trend_suggestions",
      "get_trends",
      "get_usage",
      "get_user_analytics",
      "health",
      "list_accounts",
      "list_brightdata_runs",
      "list_campaigns",
      "list_inbox",
      "list_posts",
      "list_topics",
      "list_workspaces",
      "lookup_linkedin_mention",
      "propose_post",
      "queue_engagement_reply",
      "refresh_topic",
      "save_influencer",
      "search_influencers",
      "setup_status",
      "start_media_upload",
      "update_campaign",
      "update_draft",
      "upload_media",
    ]);
    // No tool can approve, schedule, publish or send.
    expect(names.some((n) => /approve|schedule|publish|send|connect|delete/.test(n))).toBe(false);
    // ...and none can turn on or configure a paid source.
    expect(names.some((n) => /enable|settings|configure|key/.test(n))).toBe(false);
  });

  it("campaign tools and campaignIds / publishMode pass through", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return path.endsWith("/analytics") ? { totals: {} } : { id: 3 };
    });
    const tool = (name, args) => client.callTool({ name, arguments: args });
    await tool("list_campaigns", { status: "all" });
    await tool("create_campaign", { name: "Holiday", color: "#f59e0b", startsOn: "2026-11-20" });
    await tool("update_campaign", { id: 3, status: "archived" });
    await tool("get_campaign", { id: 3, includeAnalytics: true });
    await tool("propose_post", {
      content: "Hi",
      suggestedTime: "2026-11-30T16:00:00Z",
      publishMode: "schedule",
      campaignIds: [3, 4],
    });
    await tool("update_draft", { id: 9, campaignIds: [] });
    await tool("list_posts", { campaignId: 3 });
    await tool("add_suggestion_to_kanban", { ideaId: 5, campaignIds: [3] });
    expect(calls.map((c) => [c.path, c.opts?.method ?? "GET"])).toEqual([
      ["/campaigns?status=all", "GET"],
      ["/campaigns", "POST"],
      ["/campaigns/3", "PATCH"],
      ["/campaigns/3", "GET"],
      ["/campaigns/3/analytics", "GET"],
      ["/posts", "POST"],
      ["/posts/9", "PATCH"],
      ["/posts?campaignId=3", "GET"],
      ["/trends/ideas/5/send", "POST"],
    ]);
    expect(calls[1].opts.body).toEqual({
      name: "Holiday",
      color: "#f59e0b",
      startsOn: "2026-11-20",
    });
    expect(calls[2].opts.body).toEqual({ status: "archived" });
    expect(calls[5].opts.body).toMatchObject({ publishMode: "schedule", campaignIds: [3, 4] });
    expect(calls[6].opts.body.campaignIds).toEqual([]);
    expect(calls[8].opts.body).toEqual({ campaignIds: [3] });
  });

  it("Bright Data tools are read-only and save_influencer accepts profile links", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return {};
    });
    await client.callTool({ name: "brightdata_status", arguments: {} });
    await client.callTool({
      name: "list_brightdata_runs",
      arguments: { topicId: 3, active: true },
    });
    await client.callTool({ name: "get_usage", arguments: { provider: "brightdata" } });
    await client.callTool({
      name: "save_influencer",
      arguments: { platform: "facebook", handle: "https://www.facebook.com/BlueBottleCoffee" },
    });
    expect(calls.map((c) => c.path)).toEqual([
      "/settings/brightdata",
      "/brightdata/runs?topicId=3&active=true",
      "/usage?provider=brightdata",
      "/influencers",
    ]);
    expect(calls[0].opts?.method).toBeUndefined();
    expect(calls[3].opts.body.platform).toBe("facebook");
  });

  it("create_post_draft calls POST /posts on the local API", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return { id: 1, status: "draft" };
    });
    const res = await client.callTool({ name: "create_post_draft", arguments: { content: "hi" } });
    expect(calls[0]).toEqual({ path: "/posts", opts: { method: "POST", body: { content: "hi" } } });
    expect(res.content[0].text).toContain("draft");
  });

  it("propose_post sends variants and a suggested time as a draft", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return { id: 2, status: "suggested" };
    });
    await client.callTool({
      name: "propose_post",
      arguments: {
        content: "Launch",
        variants: [{ accountId: 3, text: "Launch on X" }],
        suggestedTime: "2026-10-23T15:00:00-05:00",
        asSuggestion: true,
      },
    });
    expect(calls[0]).toEqual({
      path: "/posts",
      opts: {
        method: "POST",
        body: {
          content: "Launch",
          variants: [{ accountId: 3, text: "Launch on X" }],
          scheduledAt: "2026-10-23T15:00:00-05:00",
          status: "suggested",
        },
      },
    });
  });

  it("update_draft, list_inbox and draft_reply call the right endpoints", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return {};
    });
    await client.callTool({ name: "update_draft", arguments: { id: 5, content: "v2" } });
    await client.callTool({ name: "list_inbox", arguments: { status: "open", accountId: 2 } });
    await client.callTool({ name: "draft_reply", arguments: { inboxItemId: 9, text: "Thanks!" } });
    await client.callTool({
      name: "list_inbox",
      arguments: { type: "needs_reply", platform: "instagram" },
    });
    await client.callTool({ name: "get_post_thread", arguments: { inboxItemId: 4 } });
    expect(calls.map((c) => [c.path, c.opts?.method ?? "GET"])).toEqual([
      ["/posts/5", "PATCH"],
      ["/inbox?status=open&accountId=2", "GET"],
      ["/inbox/9/reply-drafts", "POST"],
      ["/inbox?type=needs_reply&platform=instagram", "GET"],
      ["/inbox/4/thread", "GET"],
    ]);
  });

  it("trends and influencer tools call the right endpoints (drafts only)", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return path.startsWith("/influencers/7")
        ? { recentPosts: [{ id: 3, url: "u", text: "t", suggestions: [] }] }
        : {};
    });
    const call = (name, args) => client.callTool({ name, arguments: args });
    await call("list_topics", { kind: "influencer" });
    await call("add_topic", { name: "Cold foam", keywords: ["#coldfoam"] });
    await call("get_trends", { topic: "Cold foam", window: "24h" });
    await call("refresh_topic", { topic: "Cold foam" });
    await call("get_trend_suggestions", {});
    await call("add_trend_suggestion", { title: "T", content: "C" });
    await call("add_suggestion_to_kanban", { ideaId: 4 });
    await call("search_influencers", { subject: "Latte art", minFollowers: 1000, refresh: true });
    await call("save_influencer", { platform: "instagram", handle: "latteartdaily" });
    await call("get_influencer", { id: 7 });
    const replies = await call("get_engagement_replies", { influencerId: 7 });
    await call("draft_engagement_reply", { postId: 3, text: "Love it" });
    await call("queue_engagement_reply", { suggestionId: 2 });
    expect(calls.map((c) => [c.path, c.opts?.method ?? "GET"])).toEqual([
      ["/topics?kind=influencer", "GET"],
      ["/topics", "POST"],
      ["/trends?topic=Cold+foam&window=24h", "GET"],
      ["/trends/refresh", "POST"],
      ["/trends/ideas", "GET"],
      ["/trends/ideas", "POST"],
      ["/trends/ideas/4/send", "POST"],
      ["/influencers/search", "POST"],
      ["/influencers?subject=Latte+art&minFollowers=1000", "GET"],
      ["/influencers", "POST"],
      ["/influencers/7", "GET"],
      ["/influencers/7", "GET"],
      ["/influencer-posts/3/replies", "POST"],
      ["/engagement-suggestions/2/queue", "POST"],
    ]);
    expect(replies.content[0].text).toContain('"postId": 3');
  });

  it("returns a clear error when the service is down", async () => {
    const call = createApiClient({
      baseUrl: "http://127.0.0.1:1",
      token: "t",
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const client = await connect(call);
    const res = await client.callTool({ name: "health", arguments: {} });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("unified-social start");
  });
});
