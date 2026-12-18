import { defineStubAdapter } from "../adapter.js";
import * as fb from "../meta/facebook.js";
import * as ig from "../meta/instagram.js";
import * as xa from "../x/adapter.js";
import * as li from "../linkedin/adapter.js";
import * as yt from "../youtube/adapter.js";
import * as tt from "../tiktok/adapter.js";

export const x = {
  ...defineStubAdapter({
    id: "x",
    name: "X",
    capabilities: ["publish", "mentions", "analytics", "trends", "influencers"],
    notes:
      "OAuth 2.0 PKCE with your own X app. Pay-per-use on your X developer account; local monthly cap.",
  }),
  implemented: true,
  connector: "x",
  validate: xa.validate,
  canNativeSchedule: () => false,
  publish: xa.publish,
  listOwnPosts: xa.listOwnPosts,
  fetchInbox: xa.fetchInbox,
  reply: xa.reply,
  fetchMetrics: xa.fetchMetrics,
};

export const facebook = {
  ...defineStubAdapter({
    id: "facebook",
    name: "Facebook Pages",
    capabilities: ["publish", "native_schedule", "comments", "analytics"],
    notes:
      "Your own Meta app (Standard Access). Text, link, photo and one-video posts. Native scheduling 10 minutes to 30 days ahead (videos only when Facebook can fetch them from a public URL).",
  }),
  implemented: true,
  connector: "meta",
  validate: fb.validate,
  // Validation saved with a draft can be older than the current rules (drafts saved before
  // Facebook video posting still say videos are not supported), so re-run it on every read.
  revalidateOnRead: true,
  // A stored video is handed to Facebook as a short-lived public link (file_url) when this
  // installation is publicly hosted; otherwise the file is uploaded in chunks (server public-media.js).
  publicVideoLinks: true,
  canNativeSchedule: fb.canNativeSchedule,
  publish: fb.publish,
  cancelRemote: fb.cancelRemote,
  listOwnPosts: fb.listOwnPosts,
  fetchInbox: fb.fetchInbox,
  reply: fb.reply,
  fetchMetrics: fb.fetchMetrics,
  fetchPostMetrics: fb.fetchPostMetrics,
};

export const instagram = {
  ...defineStubAdapter({
    id: "instagram",
    name: "Instagram",
    capabilities: ["publish", "comments", "analytics"],
    notes:
      "Same Meta app. Image, carousel and reel posts; published by the local runner at the scheduled time.",
  }),
  implemented: true,
  connector: "meta",
  validate: ig.validate,
  // Validation depends on whether this installation is publicly hosted right now (public media
  // links), so the posts service re-runs it on every read instead of trusting the saved result.
  revalidateOnRead: true,
  // Uploaded media is handed to Instagram as short-lived public links (server public-media.js).
  publicMediaLinks: true,
  canNativeSchedule: () => false,
  publish: ig.publish,
  listOwnPosts: ig.listOwnPosts,
  fetchInbox: ig.fetchInbox,
  reply: ig.reply,
  fetchMetrics: ig.fetchMetrics,
  fetchPostMetrics: ig.fetchPostMetrics,
  checkPublishingLimit: ig.checkPublishingLimit,
};

export const linkedin = {
  ...defineStubAdapter({
    id: "linkedin",
    name: "LinkedIn",
    capabilities: ["publish", "comments", "mentions", "analytics"],
    notes:
      "Your own LinkedIn apps: Share on LinkedIn + Sign In with LinkedIn (OpenID Connect) for your profile; Community Management API for Pages, Page inbox and analytics. Published by the local runner at the scheduled time.",
  }),
  implemented: true,
  connector: "linkedin",
  validate: li.validate,
  canNativeSchedule: () => false,
  publish: li.publish,
  listOwnPosts: li.listOwnPosts,
  fetchInbox: li.fetchInbox,
  reply: li.reply,
  fetchMetrics: li.fetchMetrics,
};

export const youtube = {
  ...defineStubAdapter({
    id: "youtube",
    name: "YouTube",
    capabilities: ["publish", "comments", "analytics", "native_schedule"],
    notes:
      "Your own Google Cloud OAuth client. Upload long-form and Shorts, schedule with publishAt, read and reply to comments, and pull Analytics (views, watch time, subs). Community posts are not available via the API.",
  }),
  implemented: true,
  connector: "youtube",
  validate: yt.validate,
  canNativeSchedule: yt.canNativeSchedule,
  publish: yt.publish,
  cancelRemote: yt.cancelRemote,
  listOwnPosts: yt.listOwnPosts,
  fetchInbox: yt.fetchInbox,
  reply: yt.reply,
  moderate: yt.moderate,
  fetchMetrics: yt.fetchMetrics,
  fetchPostMetrics: yt.fetchPostMetrics,
  // Lifetime counts are one cheap call per 50 videos: read every published video each sync.
  postMetricsWindow: { days: null, max: null },
};

export const tiktok = {
  ...defineStubAdapter({
    id: "tiktok",
    name: "TikTok",
    capabilities: ["publish", "private_draft", "analytics"],
    notes:
      "Your own Desktop Login Kit app. Publishing sends a draft to the TikTok inbox (finish in the TikTok app), or posts directly when the account is switched to Direct Post and has the video.publish scope. Display API video metrics are shown in Analytics. Business Accounts API comments and insights stay behind a feature flag until you have access.",
  }),
  implemented: true,
  connector: "tiktok",
  validate: tt.validate,
  // Direct Post checks depend on the account's current posting mode and scopes.
  revalidateOnRead: true,
  canNativeSchedule: tt.canNativeSchedule,
  publish: tt.publish,
  creatorInfo: tt.creatorInfo,
  listOwnPosts: tt.listOwnPosts,
  fetchInbox: tt.fetchInbox,
  reply: tt.reply,
  fetchMetrics: tt.fetchMetrics,
};

export const reddit = defineStubAdapter({
  id: "reddit",
  name: "Reddit",
  optIn: true,
  capabilities: ["publish", "comments", "analytics"],
  notes: "Opt-in. Installed-app OAuth (no secret). Needs Reddit Data API approval.",
});

export const brightdata = defineStubAdapter({
  id: "brightdata",
  name: "Bright Data",
  optIn: true,
  capabilities: ["trends", "influencers"],
  notes:
    "Opt-in data source (user's own key), not a publishing adapter. Public data only, no logins or cookies; each platform has its own off-by-default switch in Settings → Bright Data.",
});

export const ALL = [x, facebook, instagram, linkedin, youtube, tiktok, reddit, brightdata];
