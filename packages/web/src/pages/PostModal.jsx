import { useRef, useState } from "react";
import { EXAMPLE_BRAND } from "@unified-social/core/example-data";
import { api, uploadMedia, mediaLimits } from "../api.js";
import { Avatar, Icon, PIcon, Thumb } from "../lib/icons.jsx";
import { IMPLEMENTED, P, PK, charCount, limitOf } from "../lib/platforms.js";
import { DEFAULT_YT, ytOptionsFromVariant, ytOptionsPayload, willBeShort } from "../lib/youtube.js";
import { YoutubeFields } from "./YoutubeFields.jsx";
import { TikTokDeclaration, TikTokFields, useTikTokCreator } from "./TikTokFields.jsx";
import {
  TT_INBOX_DETAIL,
  TT_INBOX_LABEL,
  isDirect,
  postModeOf,
  ttIssues,
  ttOptionsFromVariant,
  ttOptionsPayload,
} from "../lib/tiktok.js";
import { ago, fmtDay, fmtLim, fmtTime, zonedParts, zonedToIso } from "../lib/format.js";
import { colInfo } from "../lib/board.js";
import { useApp } from "../state/app.jsx";
import { demoStore } from "../state/demo-store.js";
import { Modal } from "../ui/common.jsx";
import { PublishOption } from "../ui/publish.jsx";
import { approvePlan } from "../lib/publish.js";
import {
  contentToSave,
  customized,
  effectiveText,
  ownText,
  setSingleText,
  textProblems,
} from "../lib/post-text.js";
import { CampaignPicker } from "../ui/campaigns.jsx";
import { MentionTextArea, liveMentions } from "../ui/mentions.jsx";
import { MediaImg, MissingMedia } from "../ui/media.jsx";
import {
  ACCEPT,
  MAX_UPLOAD,
  cleanMedia,
  isMissing,
  mediaDiffers,
  mediaIssues,
  nameOf,
} from "../lib/media.js";

/** LinkedIn's feed folds post text behind "…see more" after about this many characters. */
const LI_FOLD = 210;
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

// Scheduled posts are editable here too: saving first cancels the schedule (the server only edits
// unscheduled posts), so the post must be approved and scheduled again — all explicit owner actions.
const EDITABLE = new Set([
  "suggested",
  "draft",
  "pending",
  "approved",
  "missed",
  "failed",
  "cancelled",
  "scheduled",
]);
// Published posts (including TikTok inbox uploads) can be deleted too: they are hidden here only.
const DELETABLE = (s) => s !== "publishing";
const DEMO_HANDLE = {
  linkedin: "Northwind Coffee Co.",
  x: "Northwind Coffee @NorthwindCoffee",
  facebook: "Northwind Coffee Co.",
  instagram: "northwindcoffee",
  youtube: "Northwind Coffee",
  tiktok: "@northwind.coffee",
  reddit: "u/NorthwindCoffee · r/chicago",
};

function originNote(post, card) {
  if (!post)
    return (
      card?.note ??
      (card?.ai
        ? "Drafted by Copilot · example data"
        : card
          ? "Created by Alex · example data"
          : "Unsaved draft")
    );
  const o = post.origin;
  const by = post.created_by_actor ?? "";
  const viaToken =
    post.created_via === "mcp" && (by === "user" || by.startsWith("user:"))
      ? ` with ${by === "user" ? "your" : `${by.slice(5)}’s`} personal token`
      : "";
  const who =
    o === "ai"
      ? "Drafted by in-app AI"
      : o.startsWith("agent") || post.created_via === "mcp"
        ? `Drafted by MCP agent${viaToken || ` “${o.slice(6) || "agent"}”`}`
        : "Created by you";
  return `${who} · updated ${ago(post.updated_at)} ago`;
}

/** Post editor. Real posts save through the API; in Example data mode it edits the in-tab store only. */
export function PostModal({ demo, card, post, onClose }) {
  const app = useApp();
  const tz = demo ? "America/Chicago" : app.tz;
  const accounts = demo ? [] : app.liveAccounts;
  const accountOf = (p) =>
    accounts.find((a) => a.platform === p && a.status === "connected") ??
    accounts.find((a) => a.platform === p);
  const canUse = (p) => demo || Boolean(accountOf(p));
  const byId = (id) => accounts.find((a) => a.id === id);
  /** Platforms of the picked accounts, in the usual order. */
  const platformsOf = (ids) => PK.filter((k) => ids.some((id) => byId(id)?.platform === k));
  const status = card?.status ?? "draft";
  // Role: Editors edit Suggested/Draft/Pending posts; Publishers and up edit any editable post.
  const roleCanEdit = !card
    ? app.can("posts.create")
    : app.can("posts.edit_any") ||
      (app.can("posts.edit") && ["suggested", "draft", "pending"].includes(status));
  const editable = EDITABLE.has(status) && roleCanEdit;
  const canApprove = app.can("posts.approve");
  const initial = () => {
    const sched = card?.scheduledAt ? zonedParts(card.scheduledAt, tz) : null;
    const per = {};
    for (const v of post?.variants ?? [])
      if (v.text && v.text !== post.content) per[v.platform] = v.text;
    // LinkedIn Page mentions: kept with the text they belong to (the LinkedIn-only version, or
    // the text for all platforms when LinkedIn uses it).
    const liVar = (post?.variants ?? []).find((v) => v.platform === "linkedin");
    const liMentions = liVar?.mentions ?? [];
    const liCustom = liVar && per.linkedin != null;
    // Real posts target specific accounts (a workspace can have several per platform). New posts
    // start with the first connected account of each platform; the chips below add the others.
    const firstPer = PK.map(
      (k) => accounts.find((a) => a.platform === k && a.status === "connected")?.id,
    ).filter(Boolean);
    const accountIds = demo
      ? []
      : post
        ? (post.variants ?? []).map((v) => v.accountId).filter((id) => byId(id))
        : firstPer;
    return {
      accountIds,
      platforms:
        card?.platforms && (demo || !post)
          ? card.platforms
          : demo
            ? ["instagram", "x"]
            : platformsOf(accountIds),
      content: card?.content ?? "",
      per,
      media: demo
        ? (card?.media ?? (card?.thumb ? [card.thumb] : []))
        : (post?.variants[0]?.media ?? []),
      date: sched?.date ?? "",
      time: sched?.time ?? "",
      // What Approve does. Default (no option, no time): "schedule", which asks for a time, so
      // approving never publishes by surprise; "Publish immediately" is one click away.
      pmode: post?.publish_mode ?? card?.publishMode ?? "schedule",
      col: status,
      yt: ytOptionsFromVariant((post?.variants ?? []).find((v) => v.platform === "youtube")) || {
        ...DEFAULT_YT,
      },
      tt: ttOptionsFromVariant((post?.variants ?? []).find((v) => v.platform === "tiktok")),
      liSharedMentions: liCustom ? [] : liMentions,
      liOwnMentions: liCustom ? liMentions : [],
    };
  };
  const [m, setM] = useState(initial);
  const [orig] = useState(() => JSON.stringify(initial()));
  const [tab, setTab] = useState(null);
  const [seeMore, setSeeMore] = useState(false);
  const [busy, setBusy] = useState(null);
  const [mediaIn, setMediaIn] = useState("");
  /** Content tab (2+ platforms): "all" edits the text for all platforms; a platform key its own text. */
  const [ctab, setCtab] = useState("all");
  const [uploading, setUploading] = useState(0);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);
  const replaceAt = useRef(null);
  const [mediaDiff] = useState(() => !demo && mediaDiffers(post?.variants));
  /** Campaign ids. Existing posts save campaign changes at once (they never reopen the post). */
  const [camps, setCamps] = useState(() => (post?.campaigns ?? []).map((c) => c.id));
  const set = (patch) => setM((x) => ({ ...x, ...patch }));
  const dirty = JSON.stringify(m) !== orig;
  /** TikTok Direct Post: the first targeted TikTok account and its creator info. */
  const ttAccount = demo
    ? null
    : (m.accountIds.map((id) => byId(id)).find((a) => a?.platform === "tiktok") ?? null);
  const ttDirect = Boolean(ttAccount) && isDirect(ttAccount) && m.platforms.includes("tiktok");
  const ttCreator = useTikTokCreator(ttAccount?.id, ttDirect && editable);
  const ttBlocked = ttDirect && postModeOf(ttAccount).blocked === true;
  const ttProblems = ttBlocked
    ? [postModeOf(ttAccount).message]
    : ttDirect
      ? [
          ...(ttCreator.loading ? ["TikTok: still loading the account's posting settings."] : []),
          ...ttIssues(m.tt, {
            creator: ttCreator.creator,
            creatorError: ttCreator.error,
            media: m.media,
          }),
        ]
      : [];
  const t = m.platforms.includes(tab) ? tab : m.platforms[0];
  /** Two or more platforms: "Text for all platforms" plus optional "<Platform> only" versions. */
  const several = m.platforms.length > 1;
  /** One platform: a single text box holding exactly what it publishes. */
  const single = m.platforms.length === 1 ? m.platforms[0] : null;
  const ct = several && m.platforms.includes(ctab) ? ctab : "all";
  const textOf = (p) => effectiveText(m, p);
  /** LinkedIn mentions of the text LinkedIn publishes now. */
  const liMentionsNow =
    (ownText(m.per, "linkedin") != null ? m.liOwnMentions : m.liSharedMentions) ?? [];
  const custom = customized(m, m.platforms);
  const shared = m.platforms.filter((p) => !custom.includes(p));
  const listOf = (ps) => {
    const n = ps.map((p) => P[p]?.name ?? p);
    return n.length < 2 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
  };
  // Shown once something is typed, so a half-filled post says exactly what is missing.
  const typed = Boolean(m.content.trim()) || m.platforms.some((p) => ownText(m.per, p));
  const textIssue = typed ? textProblems(m, m.platforms)[0] : null;
  const at = m.date && m.time ? zonedToIso(m.date, m.time, tz) : null;
  const col = colInfo(m.col);

  const run = async (label, fn) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      app.toast(e.message, "bad");
    } finally {
      setBusy(null);
    }
  };

  /* ---------------- real API actions ---------------- */
  const body = () => ({
    content: contentToSave(m, m.platforms),
    variants: m.accountIds
      .filter((id) => byId(id))
      .map((id) => {
        const platform = byId(id).platform;
        const row = {
          accountId: id,
          text: textOf(platform),
          media: m.media.map(cleanMedia),
        };
        if (platform === "youtube") row.options = ytOptionsPayload(m.yt);
        if (platform === "tiktok" && isDirect(byId(id)))
          row.options = { tiktok: ttOptionsPayload(m.tt) };
        if (platform === "linkedin")
          row.mentions = liveMentions(
            row.text,
            ownText(m.per, "linkedin") != null ? m.liOwnMentions : m.liSharedMentions,
          ).map(({ text, urn, name, start }) => ({ text, urn, name, start }));
        return row;
      }),
    scheduledAt: at,
    publishMode: m.pmode,
  });
  const save = async () => {
    const problem = textProblems(m, m.platforms)[0];
    if (problem) throw new Error(problem);
    if (!m.platforms.length || (!demo && !m.accountIds.length))
      throw new Error("Pick at least one account.");
    if (!post)
      return (
        await api("/posts", {
          method: "POST",
          body: {
            ...body(),
            status: m.col === "suggested" ? "suggested" : "draft",
            ...(camps.length ? { campaignIds: camps } : {}),
          },
        })
      ).id;
    if (status === "scheduled") {
      await api(`/posts/${post.id}/cancel`, { method: "POST" });
      await api(`/posts/${post.id}`, { method: "PATCH", body: body() });
    } else if (dirty) {
      const extra =
        m.col !== status && (m.col === "suggested" || m.col === "draft") ? { status: m.col } : {};
      await api(`/posts/${post.id}`, { method: "PATCH", body: { ...body(), ...extra } });
    }
    return post.id;
  };
  const after = (msg) => {
    app.toast(msg, "ok");
    app.refresh();
    onClose();
  };

  /* ---------------- demo actions ---------------- */
  const demoSave = (patch, msg) => {
    const row = {
      platforms: m.platforms,
      content: contentToSave(m, m.platforms) || "Untitled post",
      media: m.media,
      thumb: m.media[0] ?? card?.thumb,
      ...patch,
    };
    demoStore.set((st) =>
      card
        ? { posts: st.posts.map((p) => (p.id === card.id ? { ...p, ...row } : p)) }
        : { posts: [...st.posts, { id: `u${Date.now()}`, ai: false, ...row }] },
    );
    app.toast(msg);
    onClose();
  };

  const onSaveDraft = async () => {
    if (status === "scheduled") {
      const ok = await app.confirm({
        title: "Unschedule and save as draft?",
        body: "Saving a scheduled post as a draft cancels its schedule. Approve and schedule it again when it’s ready.",
        ok: "Save draft",
      });
      if (!ok) return;
    }
    return demo
      ? demoSave(
          { status: m.col === "suggested" ? "suggested" : "draft", time: "Draft · just now" },
          "Saved to Drafts",
        )
      : run("save", async () => {
          await save();
          after("Saved");
        });
  };
  const targetNames = () =>
    demo
      ? m.platforms.map((p) => P[p].name)
      : m.accountIds
          .map(byId)
          .filter(Boolean)
          .map((a) => `${P[a.platform].name} ${a.handle ? `@${a.handle}` : a.displayName}`);
  const plan0 = approvePlan({
    mode: m.pmode,
    at,
    platforms: m.platforms.map((p) => P[p].name),
    targets: targetNames(),
    tz,
  });
  // TikTok Direct Post can't be approved until its required choices are made.
  const plan = ttProblems.length ? { ...plan0, error: ttProblems[0] } : plan0;
  /** Approve applies the publish option: publish now, or schedule for the picked time. */
  const onApprove = async () => {
    if (plan.error) return app.toast(plan.error, "bad");
    const ok = await app.confirm({
      title: plan.title,
      body:
        status === "scheduled"
          ? `${plan.body} This replaces the current schedule.`
          : plan.body + (demo ? " (Example data: nothing is actually posted.)" : ""),
      ok: plan.ok,
    });
    if (!ok) return;
    if (demo)
      return m.pmode === "now"
        ? demoSave({ status: "published", time: "Published just now" }, plan.done)
        : demoSave(
            {
              status: "scheduled",
              scheduledAt: at,
              publishMode: "schedule",
              time: plan.done.replace("Scheduled for ", ""),
            },
            plan.done,
          );
    run("approve", async () => {
      const id = await save();
      await api(`/posts/${id}/approve`, {
        method: "POST",
        body: m.pmode === "now" ? { publish: "now" } : { publish: "schedule", at },
      });
      after(plan.done);
    });
  };
  const onCamps = (ids) => {
    setCamps(ids);
    if (demo || !post) return;
    api(`/posts/${post.id}`, { method: "PATCH", body: { campaignIds: ids } })
      .then(() => {
        app.toast("Campaigns updated", "ok");
        app.refresh();
      })
      .catch((e) => app.toast(e.message, "bad"));
  };
  const onDelete = async () => {
    const ok = await app.confirm({
      title: "Delete this post?",
      body:
        status === "published"
          ? "This removes the post from Unified Social only. It stays on the social platform (or in the TikTok inbox), and its publishing and metrics history is kept."
          : `${status === "scheduled" ? "This cancels the schedule (including Meta’s native schedule) and " : "This "}removes the post and its per-platform versions from this computer.`,
      ok: "Delete",
      danger: true,
    });
    if (!ok) return;
    if (demo) {
      demoStore.set((st) => ({ posts: st.posts.filter((p) => p.id !== card.id) }));
      app.toast("Deleted");
      return onClose();
    }
    run("delete", async () => {
      if (status === "scheduled") await api(`/posts/${post.id}/cancel`, { method: "POST" });
      await api(`/posts/${post.id}`, { method: "DELETE" });
      after("Deleted");
    });
  };
  const onCancelSchedule = async () => {
    const ok = await app.confirm({
      title: "Unschedule this post?",
      body: "Removes the queued publish (and Meta’s native schedule) and moves the post back to Drafts. Approve and schedule it again when it’s ready.",
      ok: "Unschedule",
      danger: true,
    });
    if (!ok) return;
    if (demo)
      return demoSave(
        { status: "draft", scheduledAt: null, time: "Draft · just now" },
        "Unscheduled; moved to Drafts",
      );
    run("cancel", async () => {
      await api(`/posts/${post.id}/cancel`, { method: "POST" });
      await api(`/posts/${post.id}`, { method: "PATCH", body: { status: "draft" } });
      after("Unscheduled; moved to Drafts");
    });
  };
  const aiCall = (label, fn) => {
    if (demo)
      return app.toast(
        label === "adapt"
          ? "Tailored a version for each selected platform (example data)"
          : "Rewrote the post (example data)",
      );
    run(label, fn);
  };
  const onAdapt = () =>
    aiCall("adapt", async () => {
      const r = await api("/ai/adapt", {
        method: "POST",
        body: { content: m.content, platforms: m.platforms },
      });
      set({ per: { ...m.per, ...r.variants } });
      app.toast("Tailored a version for each selected platform", "ok");
    });
  const onRewrite = () =>
    aiCall("rewrite", async () => {
      const r = await api("/ai/rewrite", { method: "POST", body: { content: aiText } });
      set(single ? setSingleText(m, single, r.text) : { content: r.text });
    });
  const onShortenX = () =>
    aiCall("shorten", async () => {
      const r = await api("/ai/rewrite", {
        method: "POST",
        body: {
          content: textOf("x"),
          platform: "x",
          instruction: "Shorten to fit within 280 characters.",
        },
      });
      set({ per: { ...m.per, x: r.text } });
      app.toast("Created a shorter X version", "ok");
    });
  const aiAvailable = demo || app.aiOn;
  const setAccounts = (ids) => set({ accountIds: ids, platforms: platformsOf(ids) });
  const togP = (p) => {
    if (demo)
      return set({
        platforms: m.platforms.includes(p)
          ? m.platforms.filter((x) => x !== p)
          : [...m.platforms, p],
      });
    // Platform on: add its first account. Platform off: drop all of its accounts.
    if (m.platforms.includes(p))
      return setAccounts(m.accountIds.filter((id) => byId(id)?.platform !== p));
    return setAccounts([...m.accountIds, accountOf(p).id]);
  };
  const togA = (id) =>
    setAccounts(
      m.accountIds.includes(id) ? m.accountIds.filter((x) => x !== id) : [...m.accountIds, id],
    );
  /** Platforms that have more than one account in this workspace get per-account chips. */
  const multi = demo ? [] : PK.filter((k) => accounts.filter((a) => a.platform === k).length > 1);
  const addMedia = () => {
    const v = mediaIn.trim();
    if (!v) return;
    const isUrl = /^https:\/\//i.test(v);
    const type = /\.(mp4|mov|m4v|webm)(\?|$)/i.test(v) ? "video" : "image";
    set({ media: [...m.media, isUrl ? { type, url: v } : { type, path: v }] });
    setMediaIn("");
  };
  /** Upload files to the PC's media store; `at` replaces that item (e.g. a missing file). */
  const addFiles = async (files, at = null) => {
    const list = [...(files ?? [])];
    if (!list.length) return;
    if (demo) return app.toast("Uploads are off in example data");
    await mediaLimits();
    for (const f of list) {
      const kind = f.type?.startsWith("video/") ? "video" : "image";
      if (!ACCEPT.split(",").includes(f.type))
        return app.toast(`${f.name}: use JPEG, PNG, GIF, WebP images or MP4/MOV videos.`, "bad");
      if (f.size > MAX_UPLOAD[kind])
        return app.toast(
          `${f.name} is too large (${kind === "video" ? `${Math.round(MAX_UPLOAD.video / (1024 * 1024 * 1024))} GB` : "20 MB"} max).`,
          "bad",
        );
    }
    setUploading((n) => n + list.length);
    try {
      const done = [];
      for (const f of list) {
        try {
          const up = await uploadMedia(f);
          done.push({
            type: up.type,
            mediaId: up.mediaId,
            name: up.name,
            size: up.size,
            mimeType: up.mimeType,
          });
        } catch (e) {
          app.toast(`${f.name}: ${e.message}`, "bad");
        }
      }
      if (!done.length) return;
      setM((x) => {
        const media = [...x.media];
        if (at != null && media[at]) {
          media.splice(at, 1, { ...done[0], altText: media[at].altText }, ...done.slice(1));
        } else media.push(...done);
        return { ...x, media };
      });
      app.toast(
        at != null
          ? "Replaced the media"
          : `Uploaded ${done.length} file${done.length > 1 ? "s" : ""}`,
        "ok",
      );
    } finally {
      setUploading((n) => Math.max(0, n - list.length));
    }
  };
  const pickFiles = (at = null) => {
    replaceAt.current = at;
    fileRef.current?.click();
  };
  const onDrop = (e) => {
    e.preventDefault();
    setDrag(false);
    if (!ro) addFiles(e.dataTransfer?.files);
  };
  /** Edit one platform's own text ("<Platform> only"), started with Customize. */
  const setPer = (p, text) => set({ per: { ...m.per, [p]: text } });
  const revertPer = (p) => {
    const per = { ...m.per };
    delete per[p];
    set({ per });
  };
  const openVersion = (p) => {
    setCtab(p);
    setTab(p);
  };
  /** Start a "<Platform> only" version from the text for all platforms. */
  const customize = (p) => {
    if (p === "linkedin" && m.per[p] == null) set({ liOwnMentions: m.liSharedMentions ?? [] });
    setPer(p, m.per[p] ?? m.content);
    openVersion(p);
  };
  /** Text the AI buttons work on: the single box, or the text for all platforms. */
  const aiText = single ? textOf(single) : m.content;
  const pickedOf = (p) => m.accountIds.map(byId).find((a) => a?.platform === p) ?? accountOf(p);
  const handle = (p) =>
    demo
      ? DEMO_HANDLE[p]
      : p === "linkedin"
        ? (pickedOf(p)?.displayName ?? pickedOf(p)?.handle ?? P[p]?.name)
        : (pickedOf(p)?.handle ?? pickedOf(p)?.displayName ?? P[p]?.name);
  const brandName = demo
    ? EXAMPLE_BRAND.name
    : pickedOf(t)?.displayName || app.workspace?.name || handle(t) || "You";
  const xLen = charCount(textOf("x"));
  const ytShort = t === "youtube" && willBeShort(m.yt, m.media);
  const vert = t === "instagram" || t === "tiktok" || ytShort;
  const prevMedia = m.media[0];
  /** What this platform's preview shows (X shows at most 4; LinkedIn one video). */
  const prevList = demo ? [] : t === "x" ? m.media.slice(0, 4) : m.media;
  // Missing files have their own notice in the Media section; list the other platform rules here.
  const tabIssues = demo || !t ? [] : mediaIssues(t, m.media).filter((s) => !/on this PC/.test(s));
  // LinkedIn feed look: text folds after about 210 characters behind "…see more"; a link with
  // no media becomes an article card (title read from the page when it publishes).
  const li = t === "linkedin";
  const liText = textOf("linkedin");
  const liFold = li && !seeMore && charCount(liText) > LI_FOLD;
  const liLink = li && !prevMedia ? /https?:\/\/[^\s<>"]+/.exec(liText)?.[0] : null;
  const liHost = liLink ? hostOf(liLink) : null;
  const validation = (post?.variants ?? []).flatMap((v) =>
    (v.validation ?? []).map((msg) => `${P[v.platform]?.name}: ${msg}`),
  );
  const statusOptions =
    editable && (status === "suggested" || status === "draft" || !card)
      ? ["suggested", "draft"]
      : [status];
  const ro = !editable;

  return (
    <Modal onClose={onClose} testid="post-modal">
      <div className="mh">
        <h2>{card ? (ro ? "Post" : "Edit post") : "New post"}</h2>
        <span className="status-pill" style={{ background: `${col.c}22`, color: col.c }}>
          ● {status === "failed" ? "Failed" : col.n}
        </span>
        {card?.ai && <span className="ai-tag">✦ AI-created</span>}
        <span className="faint ell" style={{ fontSize: 11.5 }}>
          {originNote(post, card)}
        </span>
        <button className="iconbtn" style={{ marginLeft: "auto" }} onClick={onClose} title="Close">
          <Icon n="x" />
        </button>
      </div>
      <div className="mbody">
        <div className="mleft">
          <div>
            <div className="flbl">Publish to</div>
            <div className="ptog">
              {PK.map((k) => (
                <button
                  key={k}
                  className={m.platforms.includes(k) ? "on" : ""}
                  disabled={ro || !canUse(k)}
                  title={
                    canUse(k)
                      ? undefined
                      : IMPLEMENTED.has(k)
                        ? `Connect ${P[k].name} first`
                        : `${P[k].name} isn’t supported yet`
                  }
                  onClick={() => togP(k)}
                  data-testid={`plat-${k}`}
                >
                  <span className="ck" />
                  <PIcon p={k} s={18} />
                  {P[k].name}
                </button>
              ))}
            </div>
            {multi.length > 0 && (
              <div className="achips" data-testid="account-chips">
                {multi.map((k) => (
                  <div className="row" key={k} style={{ gap: 6, flexWrap: "wrap" }}>
                    <span className="faint" style={{ fontSize: 11.5, minWidth: 70 }}>
                      {P[k].name} accounts
                    </span>
                    {accounts
                      .filter((a) => a.platform === k)
                      .map((a) => (
                        <button
                          key={a.id}
                          className={`achip ${m.accountIds.includes(a.id) ? "on" : ""}`}
                          disabled={ro}
                          onClick={() => togA(a.id)}
                          data-testid={`account-chip-${a.id}`}
                          title={a.status !== "connected" ? `Status: ${a.status}` : undefined}
                        >
                          <PIcon p={k} s={14} />
                          {a.handle ? `@${a.handle}` : a.displayName}
                        </button>
                      ))}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div className="flbl">
              Content
              {aiAvailable && !ro && (
                <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                  {several && (
                    <button
                      className="btn sm ai"
                      style={{ textTransform: "none", letterSpacing: 0 }}
                      onClick={onAdapt}
                      disabled={!!busy || !m.content.trim()}
                    >
                      <Icon n="sparkles" s={13} />
                      {busy === "adapt" ? "Adapting…" : "Adapt per platform"}
                    </button>
                  )}
                  <button
                    className="btn sm"
                    style={{ textTransform: "none", letterSpacing: 0 }}
                    onClick={onRewrite}
                    disabled={!!busy || !aiText.trim()}
                  >
                    <Icon n="refresh" s={13} />
                    {busy === "rewrite" ? "Rewriting…" : "Rewrite"}
                  </button>
                </span>
              )}
            </div>
            {!several ? (
              <>
                <MentionTextArea
                  className="medit"
                  value={single ? textOf(single) : m.content}
                  readOnly={ro}
                  enabled={!demo && !ro && single === "linkedin"}
                  accountId={demo ? undefined : pickedOf("linkedin")?.id}
                  mentions={liMentionsNow}
                  onMentions={(li) => set({ liSharedMentions: li })}
                  onChange={(v) =>
                    set({
                      ...(single ? setSingleText(m, single, v) : { content: v }),
                      // The single box drops a separate version, so its mentions move with it.
                      ...(single === "linkedin" ? { liSharedMentions: liMentionsNow } : {}),
                    })
                  }
                  placeholder="What do you want to share?"
                  data-testid="post-content"
                />
                <div className="faint" style={{ fontSize: 11.5, marginTop: 6 }}>
                  {single ? (
                    <>
                      <span
                        className={charCount(textOf(single)) > limitOf(single) ? "down" : ""}
                        data-testid="single-count"
                      >
                        {charCount(textOf(single))}/{fmtLim(limitOf(single))}
                      </span>{" "}
                      · Posting to {P[single].name}. Pick more accounts above to post elsewhere too;
                      you can then customize the text for each platform.
                    </>
                  ) : (
                    "Pick the accounts to post to above."
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="ctabs" role="tablist" data-testid="content-tabs">
                  <button
                    role="tab"
                    className={ct === "all" ? "on" : ""}
                    onClick={() => setCtab("all")}
                    data-testid="ctab-all"
                  >
                    Text for all platforms
                  </button>
                  {m.platforms.map((k) => {
                    const over = charCount(textOf(k)) > limitOf(k);
                    const own = m.per[k] != null;
                    return (
                      <button
                        key={k}
                        role="tab"
                        className={`${ct === k ? "on" : ""} ${over ? "over" : ""}`}
                        onClick={() => openVersion(k)}
                        data-testid={`ctab-${k}`}
                        title={
                          own
                            ? `${P[k].name} has its own text`
                            : `${P[k].name} uses the text for all platforms`
                        }
                      >
                        <PIcon p={k} s={14} />
                        {P[k].name}
                        {own && <span className="tl-tag">custom</span>}
                        {over && <Icon n="alert" s={12} />}
                      </button>
                    );
                  })}
                </div>
                {ct === "all" ? (
                  <>
                    <MentionTextArea
                      className="medit"
                      value={m.content}
                      readOnly={ro}
                      enabled={!demo && !ro && shared.includes("linkedin")}
                      accountId={demo ? undefined : pickedOf("linkedin")?.id}
                      mentions={m.liSharedMentions}
                      onMentions={(li) => set({ liSharedMentions: li })}
                      onChange={(v) => set({ content: v })}
                      placeholder={
                        shared.length
                          ? "What do you want to share? Used by every selected platform without its own text."
                          : "Not used: every selected platform has its own text."
                      }
                      data-testid="post-content"
                    />
                    <div className="faint" style={{ fontSize: 11.5, marginTop: 6 }}>
                      {shared.length ? (
                        <>
                          Used by {listOf(shared)}.
                          {custom.length > 0 && (
                            <>
                              {" "}
                              {listOf(custom)}{" "}
                              {custom.length === 1 ? "uses its own text" : "use their own text"}.
                            </>
                          )}
                        </>
                      ) : (
                        <>Every selected platform has its own text, so this text isn’t used.</>
                      )}{" "}
                      {!ro &&
                        [
                          ...shared.map((p) => (
                            <button
                              key={p}
                              className="lnk inl"
                              onClick={() => customize(p)}
                              data-testid={`tailor-${p}`}
                            >
                              Customize for {P[p].name}
                            </button>
                          )),
                          ...(custom.length
                            ? [
                                <button
                                  key="all"
                                  className="lnk inl"
                                  onClick={() => set({ per: {} })}
                                  data-testid="use-all-everywhere"
                                >
                                  Use this text everywhere
                                </button>,
                              ]
                            : []),
                        ].map((el, i) => (
                          <span key={el.key}>
                            {i > 0 && " · "}
                            {el}
                          </span>
                        ))}
                    </div>
                  </>
                ) : m.per[ct] != null ? (
                  <>
                    <div className="faint" style={{ fontSize: 11.5, marginBottom: 4 }}>
                      <b style={{ color: "var(--text)" }}>{P[ct].name} only</b> (replaces the text
                      for all platforms)
                    </div>
                    <MentionTextArea
                      className="medit"
                      value={m.per[ct]}
                      readOnly={ro}
                      enabled={!demo && !ro && ct === "linkedin"}
                      accountId={demo ? undefined : pickedOf("linkedin")?.id}
                      mentions={m.liOwnMentions}
                      onMentions={(li) => set({ liOwnMentions: li })}
                      onChange={(v) => setPer(ct, v)}
                      placeholder={`Text for ${P[ct].name} only`}
                      data-testid={`post-content-${ct}`}
                    />
                    <div
                      className="row faint"
                      style={{ fontSize: 11.5, marginTop: 6, gap: 8, flexWrap: "wrap" }}
                    >
                      <span
                        className={charCount(textOf(ct)) > limitOf(ct) ? "down" : ""}
                        data-testid={`version-count-${ct}`}
                      >
                        {charCount(textOf(ct))}/{fmtLim(limitOf(ct))}
                      </span>
                      <span>·</span>
                      <span>Only {P[ct].name} posts this text.</span>
                      {!ro && (
                        <button
                          className="lnk inl"
                          onClick={() => revertPer(ct)}
                          data-testid={`revert-${ct}`}
                        >
                          Remove it and use the text for all platforms
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <textarea
                      className="medit inherit"
                      value={m.content}
                      readOnly
                      placeholder={`Nothing yet. Write the text for all platforms, or customize the text for ${P[ct].name}.`}
                      data-testid={`post-content-${ct}`}
                    />
                    <div
                      className="row faint"
                      style={{ fontSize: 11.5, marginTop: 6, gap: 8, flexWrap: "wrap" }}
                    >
                      <span
                        className={charCount(textOf(ct)) > limitOf(ct) ? "down" : ""}
                        data-testid={`version-count-${ct}`}
                      >
                        {charCount(textOf(ct))}/{fmtLim(limitOf(ct))}
                      </span>
                      <span>·</span>
                      <span>{P[ct].name} uses the text for all platforms.</span>
                      {!ro && (
                        <>
                          <button
                            className="lnk inl"
                            onClick={() => customize(ct)}
                            data-testid={`tailor-${ct}`}
                          >
                            Customize for {P[ct].name}
                          </button>
                          <button
                            className="lnk inl"
                            onClick={() => setCtab("all")}
                            data-testid={`edit-all-from-${ct}`}
                          >
                            Edit the text for all platforms
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
            {!ro && textIssue && (
              <div
                className="why"
                style={{ border: "1px solid rgba(239,68,68,.35)", margin: "8px 0 0" }}
                data-testid="text-issue"
              >
                <span style={{ color: "#f87171", display: "inline-flex" }}>
                  <Icon n="info" s={13} />
                </span>
                <span>{textIssue}</span>
              </div>
            )}
          </div>
          <div>
            <div className="flbl">Character count by platform</div>
            <div className="counts" data-testid="counts">
              {m.platforms.map((k) => {
                const len = charCount(textOf(k));
                const l = limitOf(k);
                const over = len > l;
                return (
                  <button
                    key={k}
                    type="button"
                    className={`cnt-i ${over ? "over" : ""} ${ct === k ? "on" : ""}`}
                    onClick={() => openVersion(k)}
                    data-testid={`count-${k}`}
                    title={`${P[k].name}${m.per[k] != null ? " (own text)" : " (text for all platforms)"}${P[k].limitNote ? ` (${P[k].limitNote})` : ""}${P[k].limitVerified ? "" : " · limit not verified from official docs"} · click to edit`}
                  >
                    <PIcon p={k} s={15} />
                    <span className="b">
                      <i style={{ width: `${Math.max(2, Math.min(100, (len / l) * 100))}%` }} />
                    </span>
                    <span className={over ? "down" : "faint"}>
                      {len}/{P[k].limitVerified ? "" : "≈"}
                      {fmtLim(l)}
                    </span>
                  </button>
                );
              })}
            </div>
            {m.platforms.some((k) => !P[k].limitVerified) && (
              <div className="faint" style={{ fontSize: 10.5, marginTop: 4 }}>
                ≈ limit not verified from the platform’s official docs
              </div>
            )}
          </div>
          {m.platforms.includes("youtube") && (
            <YoutubeFields yt={m.yt} setYt={(yt) => set({ yt })} media={m.media} ro={ro} />
          )}
          {m.platforms.includes("tiktok") && (
            <TikTokFields
              tt={m.tt}
              setTt={(tt) => set({ tt })}
              account={ttAccount}
              creatorState={ttCreator}
              media={m.media}
              ro={ro}
              demo={demo}
            />
          )}
          <div>
            <div className="flbl">
              Media
              {!demo && (
                <span
                  className="faint"
                  style={{
                    marginLeft: "auto",
                    textTransform: "none",
                    letterSpacing: 0,
                    fontWeight: 400,
                  }}
                >
                  Shared by all platforms
                </span>
              )}
            </div>
            {!demo && m.media.some(isMissing) && (
              <div className="notice bad" style={{ margin: "0 0 8px" }} data-testid="media-missing">
                <Icon n="alert" />
                <div>
                  <b>Media missing — the file isn’t on this PC.</b> It was attached as a path on
                  another computer ({m.media.filter(isMissing).map(nameOf).join(", ")}), which
                  Unified Social can’t read. Replace it with an upload.
                </div>
              </div>
            )}
            {mediaDiff && (
              <div
                className="faint"
                style={{ fontSize: 11.5, marginBottom: 6 }}
                data-testid="media-differs"
              >
                The accounts of this post had different media; saving gives all of them the media
                below.
              </div>
            )}
            <div
              className={`media ${drag ? "drag" : ""}`}
              data-testid="media-drop"
              onDragOver={(e) => {
                if (demo || ro) return;
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={onDrop}
            >
              {m.media.map((x, i) =>
                demo ? (
                  <Thumb key={i} t={x} w={72} h={72} fs={28} />
                ) : isMissing(x) ? (
                  <div key={i} className="mthumb missing" data-testid={`media-item-${i}`}>
                    <MissingMedia
                      item={x}
                      compact
                      ro={ro}
                      onReplace={() => pickFiles(i)}
                      testid={`media-missing-${i}`}
                    />
                    {!ro && (
                      <button
                        className="rm"
                        onClick={() => set({ media: m.media.filter((_, j) => j !== i) })}
                        title="Remove"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    key={i}
                    className="mthumb"
                    title={nameOf(x) || x.url || x.path}
                    data-testid={`media-item-${i}`}
                  >
                    <MediaImg item={x} />
                    {!ro && (
                      <button
                        className="rm"
                        onClick={() => set({ media: m.media.filter((_, j) => j !== i) })}
                        title="Remove"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ),
              )}
              {demo ? (
                <div className="add" onClick={() => app.toast("Add media (example data)")}>
                  <Icon n="img" s={20} />
                </div>
              ) : (
                !ro && (
                  <>
                    <button
                      type="button"
                      className="add upl"
                      onClick={() => pickFiles(null)}
                      disabled={uploading > 0}
                      data-testid="media-upload"
                      title="Upload images or videos (or drop files here)"
                    >
                      <Icon n="upload" s={18} />
                      <span>{uploading ? "Uploading…" : "Upload"}</span>
                    </button>
                    <input
                      ref={fileRef}
                      type="file"
                      accept={ACCEPT}
                      multiple
                      hidden
                      data-testid="media-file"
                      onChange={(e) => {
                        const files = e.target.files;
                        const at = replaceAt.current;
                        replaceAt.current = null;
                        addFiles(files, at).finally(() => {
                          if (fileRef.current) fileRef.current.value = "";
                        });
                      }}
                    />
                    <div className="fld" style={{ flex: 1, minWidth: 200 }}>
                      <Icon n="link" />
                      <input
                        placeholder="…or a public https URL (or a file path on this PC)"
                        value={mediaIn}
                        onChange={(e) => setMediaIn(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && addMedia()}
                        data-testid="media-url"
                      />
                      <button className="btn sm" onClick={addMedia}>
                        Add
                      </button>
                    </div>
                  </>
                )
              )}
            </div>
            {!demo && !ro && (
              <div className="faint" style={{ fontSize: 10.5, marginTop: 4 }}>
                Drop files here or use Upload — they’re stored on the PC running Unified Social, so
                this works from any paired device. JPEG/PNG/GIF/WebP up to 20 MB, MP4/MOV up to 4 GB
                by default.
                {m.platforms.includes("instagram") &&
                  " Instagram: uploads work when Unified Social is publicly hosted (internet mode); otherwise paste a public https URL above (JPEG images, 8 MB max)."}
              </div>
            )}
          </div>
          <PublishOption
            mode={m.pmode}
            setMode={(pmode) => set({ pmode })}
            date={m.date}
            time={m.time}
            setDate={(date) => set({ date })}
            setTime={(time) => set({ time })}
            tz={tz}
            ro={ro}
            fbNote={m.platforms.includes("facebook")}
          />
          {!demo && <CampaignPicker value={camps} onChange={onCamps} saved={Boolean(post)} />}
          <div className="fields" style={{ gridTemplateColumns: "1fr" }}>
            <div>
              <div className="flbl">Status</div>
              <div className="fld">
                <select
                  value={m.col}
                  disabled={statusOptions.length < 2}
                  onChange={(e) => set({ col: e.target.value })}
                  title="Approving uses the publish option above"
                >
                  {statusOptions.map((s) => (
                    <option key={s} value={s}>
                      {colInfo(s).n}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
          {demo && (
            <div className="row" style={{ gap: 6 }}>
              <span className="ai-tag">✦ AI</span>
              <span className="muted" style={{ fontSize: 12 }}>
                Best time for this audience:{" "}
                <b style={{ color: "var(--text)" }}>Thu–Fri 7:30–8:30 AM CT</b> (Instagram and
                TikTok peak). Expected reach 60–95K.
              </span>
            </div>
          )}
        </div>
        <div className="mright">
          <div className="flbl" style={{ margin: 0 }}>
            Preview
          </div>
          <div className="ptabs">
            {m.platforms.map((k) => (
              <button key={k} className={k === t ? "on" : ""} onClick={() => setTab(k)}>
                <PIcon p={k} s={16} />
                {P[k].name}
              </button>
            ))}
          </div>
          {t ? (
            <div
              className={`prev${t === "youtube" ? (ytShort ? " yt-short" : " yt-long") : ""}`}
              data-testid="preview"
            >
              <div className="ph">
                <Avatar name={brandName} s={32} color={demo ? EXAMPLE_BRAND.color : undefined} />
                <div className="grow">
                  <b style={{ fontSize: 12.5 }}>{handle(t)}</b>
                  <div className="faint" style={{ fontSize: 11 }}>
                    {li &&
                      `${demo || pickedOf("linkedin")?.meta?.kind !== "person" ? "Company Page" : "Profile"} · `}
                    {at
                      ? `${fmtDay(at, tz).replace(/, \d{4}$/, "")} · ${fmtTime(at, tz)}`
                      : "Not scheduled"}
                  </div>
                </div>
                <PIcon p={t} s={18} />
              </div>
              {t === "youtube" && (m.yt.title || ytShort) && (
                <div className="yt-title" data-testid="yt-preview-title">
                  {m.yt.title || "Untitled video"}
                  {ytShort && <span className="yt-badge">Shorts</span>}
                </div>
              )}
              {!vert && !li && t !== "youtube" && (
                <div className="pt">
                  {t === "x" && xLen > 280
                    ? [...textOf("x")].slice(0, 279).join("") + "…"
                    : textOf(t)}
                </div>
              )}
              {t === "youtube" && !ytShort && textOf("youtube") && (
                <div className="pt" data-testid="yt-preview-desc">
                  {textOf("youtube")}
                </div>
              )}
              {li && (
                <div className="pt" data-testid="li-text">
                  {liFold ? [...liText].slice(0, LI_FOLD).join("").trimEnd() : liText}
                  {liFold && (
                    <>
                      …{" "}
                      <button className="li-more" onClick={() => setSeeMore(true)}>
                        see more
                      </button>
                    </>
                  )}
                </div>
              )}
              {liLink && (
                <div className="li-card" data-testid="li-card">
                  <div className="li-thumb">
                    <Icon n="link" s={18} />
                  </div>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <b className="ell" style={{ display: "block" }}>
                      {demo ? "Northwind Coffee · Fall menu" : "Title from the page"}
                    </b>
                    <span className="faint ell" style={{ display: "block" }}>
                      {liHost}
                    </span>
                  </div>
                </div>
              )}
              {prevMedia &&
                (demo ? (
                  <div className="pm" style={{ background: prevMedia.g }}>
                    {prevMedia.e}
                  </div>
                ) : (
                  <div
                    className={`pmgrid n${Math.min(prevList.length, 4)}`}
                    data-testid="preview-media"
                  >
                    {prevList.slice(0, 4).map((x, i) =>
                      isMissing(x) ? (
                        <MissingMedia
                          key={i}
                          item={x}
                          ro={ro}
                          compact={prevList.length > 1}
                          onReplace={() => pickFiles(m.media.indexOf(x))}
                          testid={`preview-missing-${i}`}
                        />
                      ) : (
                        <div key={i} className="pmi">
                          <MediaImg item={x} />
                        </div>
                      ),
                    )}
                  </div>
                ))}
              {vert && (
                <div
                  className="pt clamp3"
                  style={{ marginTop: 10, paddingBottom: 0, marginBottom: 10 }}
                >
                  <b>{handle(t)}</b> {textOf(t)}
                </div>
              )}
              <div className="pa">
                <span>
                  <Icon n="heart" s={13} />
                  Like
                </span>
                <span>
                  <Icon n="msg" s={13} />
                  Comment
                </span>
                <span>
                  <Icon n="repeat" s={13} />
                  {li ? "Repost" : "Share"}
                </span>
                {li && (
                  <span>
                    <Icon n="send" s={13} />
                    Send
                  </span>
                )}
                <span
                  style={{ marginLeft: "auto" }}
                  className={charCount(textOf(t)) > limitOf(t) ? "down" : ""}
                >
                  {charCount(textOf(t))} / {fmtLim(limitOf(t))}
                </span>
              </div>
            </div>
          ) : (
            <div className="faint">Select a platform</div>
          )}
          {m.platforms.includes("x") && xLen > 280 && (
            <div className="why" style={{ border: "1px solid rgba(239,68,68,.35)", margin: 0 }}>
              <span style={{ color: "#f87171", display: "inline-flex" }}>
                <Icon n="info" s={13} />
              </span>
              <span>
                Too long for X by {xLen - 280} characters.{" "}
                {!ro && several && ct !== "x" && (
                  <button
                    className="lnk inl"
                    onClick={() => (m.per.x != null ? openVersion("x") : customize("x"))}
                    data-testid="edit-x-version"
                  >
                    {m.per.x != null ? "Edit the X text" : "Customize for X"}
                  </button>
                )}{" "}
                {aiAvailable && !ro && (
                  <b className="spark" style={{ cursor: "pointer" }} onClick={onShortenX}>
                    ✦ Shorten for X
                  </b>
                )}
              </span>
            </div>
          )}
          {tabIssues.length > 0 && (
            <div className="notice warn" style={{ margin: 0 }} data-testid="preview-media-issues">
              <Icon n="img" />
              <div>
                {tabIssues.map((v, i) => (
                  <div key={i}>
                    {P[t]?.name}: {v}
                  </div>
                ))}
              </div>
            </div>
          )}
          {validation.length > 0 && (
            <div className="notice warn" style={{ margin: 0 }} data-testid="saved-validation">
              <Icon n="alert" />
              <div>
                {dirty && <div className="faint">Checks from the last save:</div>}
                {validation.map((v, i) => (
                  <div key={i}>{v}</div>
                ))}
              </div>
            </div>
          )}
          {post?.variants.some((v) => v.status === "inbox") && (
            <div className="notice warn" style={{ margin: 0 }} data-testid="tiktok-inbox-notice">
              <Icon n="info" />
              <div>
                <b>{TT_INBOX_LABEL}</b> · {TT_INBOX_DETAIL}
              </div>
            </div>
          )}
          {post?.variants.some((v) => v.lastError) && (
            <div className="notice bad" style={{ margin: 0 }}>
              <Icon n="alert" />
              <div>
                {post.variants
                  .filter((v) => v.lastError)
                  .map((v) => (
                    <div key={v.id}>
                      {P[v.platform]?.name}: {v.lastError}
                    </div>
                  ))}
              </div>
            </div>
          )}
          {post?.variants.some((v) => v.publication?.url) && (
            <div className="faint" style={{ fontSize: 12 }}>
              {post.variants
                .filter((v) => v.publication?.url)
                .map((v) => (
                  <div key={v.id}>
                    <a className="lnk" href={v.publication.url} target="_blank" rel="noreferrer">
                      View on {P[v.platform]?.name} ↗
                    </a>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
      <div className="mf">
        <button
          className="btn"
          style={{ color: "#f87171" }}
          onClick={onDelete}
          disabled={!card || !DELETABLE(status) || !!busy || !app.can("posts.delete")}
          title={
            app.can("posts.delete") ? undefined : `Your role (${app.roleLabel}) can't delete posts`
          }
          data-testid="delete-post"
        >
          <Icon n="trash" />
          Delete
        </button>
        {status === "scheduled" && app.can("posts.unschedule") && (
          <button
            className="btn"
            onClick={onCancelSchedule}
            disabled={!!busy}
            data-testid="cancel-schedule"
            title="Keep the post, stop the scheduled publish"
          >
            <Icon n="pause" />
            Unschedule
          </button>
        )}
        <span className="faint" style={{ fontSize: 11.5 }}>
          {demo
            ? "Example data · changes stay in this tab"
            : post
              ? dirty
                ? "Unsaved changes"
                : `Saved ${ago(post.updated_at)} ago`
              : "Not saved yet"}
        </span>
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            {ro ? "Close" : "Cancel"}
          </button>
          {!ro && (
            <>
              <button
                className="btn"
                onClick={onSaveDraft}
                disabled={!!busy}
                data-testid="save-draft"
              >
                {busy === "save" ? "Saving…" : "Save draft"}
              </button>
              {canApprove && ttDirect && <TikTokDeclaration tt={m.tt} />}
              {canApprove && (
                <button
                  className="btn ok"
                  onClick={onApprove}
                  disabled={!!busy}
                  title={plan.error ?? plan.ok}
                  data-testid="approve"
                >
                  <Icon n={m.pmode === "now" ? "send" : "cal"} />
                  {busy === "approve" ? "Approving…" : (plan.button ?? "Approve & schedule")}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
