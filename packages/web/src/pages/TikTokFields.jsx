import { useEffect, useState } from "react";
import { api } from "../api.js";
import { Icon } from "../lib/icons.jsx";
import {
  TT_BC_URL,
  TT_BRANDED_PRIVATE_HINT,
  TT_DISCLOSURE_HINT,
  TT_MUSIC_URL,
  TT_BIZ_PUBLIC_NOTE,
  TT_PROCESSING_NOTE,
  commercialLabel,
  declaration,
  durationIssue,
  postModeOf,
  privacyChoices,
} from "../lib/tiktok.js";

/**
 * TikTok Query Creator Info for a Direct Post account (nickname, avatar, privacy options,
 * interaction settings, max duration). Loaded each time the editor opens, as TikTok asks.
 */
export function useTikTokCreator(accountId, enabled) {
  const key = enabled && accountId ? accountId : null;
  const [state, setState] = useState({ key: null, creator: null, error: null });
  useEffect(() => {
    if (key == null) return undefined;
    let live = true;
    api(`/accounts/${key}/tiktok/creator-info`)
      .then((creator) => live && setState({ key, creator, error: null }))
      .catch((e) => live && setState({ key, creator: null, error: e.message }));
    return () => {
      live = false;
    };
  }, [key]);
  if (key == null) return { creator: null, error: null, loading: false };
  if (state.key !== key) return { creator: null, error: null, loading: true };
  return { creator: state.creator, error: state.error, loading: false };
}

const BC = (
  <a href={TT_BC_URL} target="_blank" rel="noreferrer">
    Branded Content Policy
  </a>
);
const MUSIC = (
  <a href={TT_MUSIC_URL} target="_blank" rel="noreferrer">
    Music Usage Confirmation
  </a>
);

/** "By posting, you agree to TikTok's ..." shown next to Approve for Direct Post. */
export function TikTokDeclaration({ tt }) {
  const d = declaration(tt);
  return (
    <span className="faint" style={{ fontSize: 11.5 }} data-testid="tt-declaration">
      {d.lead} {d.links.includes("bc") ? <>{BC} and </> : null}
      {MUSIC}.
    </span>
  );
}

function Check({ label, checked, onChange, disabled, title, testid }) {
  return (
    <label
      className="row"
      style={{ gap: 6, opacity: disabled ? 0.5 : 1, cursor: disabled ? "not-allowed" : "pointer" }}
      title={title}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        data-testid={testid}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

/**
 * TikTok settings in the post editor. Inbox mode: a short note. Direct Post mode: the creator's
 * nickname and avatar, a privacy dropdown with no default, Comment/Duet/Stitch (off by default,
 * greyed out when the creator turned them off), commercial content disclosure, an AI label,
 * a duration check and the processing note (Content Sharing Guidelines).
 */

/** Business API (public) mode: interaction toggles and content disclosure, no privacy choice. */
function BusinessFields({ tt, set, creatorState, media, ro }) {
  const { creator, error, loading } = creatorState ?? {};
  const dur = durationIssue(media, creator);
  const toggle = (key, disabledKey, label) => {
    const off = creator?.[disabledKey] === true;
    return (
      <label className="row" style={{ gap: 6, opacity: off ? 0.5 : 1 }} key={key}>
        <input
          type="checkbox"
          data-testid={"tt-biz-" + key}
          checked={!off && tt[key] === true}
          disabled={ro || off}
          onChange={(e) => set({ [key]: e.target.checked })}
        />
        {label}
        {off && <span className="faint"> (turned off on this account)</span>}
      </label>
    );
  };
  return (
    <div className="yt-fields" data-testid="tiktok-fields">
      <div className="flbl">TikTok · Business API (public)</div>
      {loading && <div className="faint">Loading the TikTok account…</div>}
      {error && (
        <div className="notice bad" style={{ margin: "6px 0 0" }} data-testid="tt-creator-error">
          <Icon n="alert" />
          <div>TikTok can't post to this account right now: {error}</div>
        </div>
      )}
      {creator && (
        <div className="row" style={{ gap: 8, marginTop: 6 }} data-testid="tt-creator">
          {creator.avatarUrl && (
            <img
              src={creator.avatarUrl}
              alt=""
              width={24}
              height={24}
              style={{ borderRadius: 12 }}
            />
          )}
          <span>{creator.nickname || creator.username}</span>
          {creator.username && <span className="faint">@{creator.username}</span>}
        </div>
      )}
      <div className="faint" style={{ fontSize: 12, marginTop: 6 }} data-testid="tt-biz-note">
        {TT_BIZ_PUBLIC_NOTE}
      </div>
      <div className="flbl" style={{ marginTop: 8 }}>
        Allow viewers to
      </div>
      <div className="row" style={{ gap: 14, flexWrap: "wrap" }}>
        {toggle("allowComment", "commentDisabled", "Comment")}
        {toggle("allowDuet", "duetDisabled", "Duet")}
        {toggle("allowStitch", "stitchDisabled", "Stitch")}
      </div>
      <div className="flbl" style={{ marginTop: 8 }}>
        Content disclosure
      </div>
      <label className="row" style={{ gap: 6 }}>
        <input
          type="checkbox"
          data-testid="tt-biz-yourBrand"
          checked={tt.yourBrand === true}
          disabled={ro}
          onChange={(e) => set({ yourBrand: e.target.checked })}
        />
        Promotional content (promotes your own brand)
      </label>
      <label className="row" style={{ gap: 6 }}>
        <input
          type="checkbox"
          data-testid="tt-biz-brandedContent"
          checked={tt.brandedContent === true}
          disabled={ro}
          onChange={(e) => set({ brandedContent: e.target.checked })}
        />
        Paid partnership (branded content for a third party)
      </label>
      <label className="row" style={{ gap: 6 }}>
        <input
          type="checkbox"
          data-testid="tt-biz-isAigc"
          checked={tt.isAigc === true}
          disabled={ro}
          onChange={(e) => set({ isAigc: e.target.checked })}
        />
        AI-generated content
      </label>
      {dur && (
        <div className="notice bad" style={{ margin: "6px 0 0" }} data-testid="tt-duration">
          <Icon n="alert" />
          <div>{dur}</div>
        </div>
      )}
    </div>
  );
}

export function TikTokFields({ tt, setTt, account, creatorState, media, ro, demo }) {
  const mode = postModeOf(account);
  const set = (patch) => setTt({ ...tt, ...patch });
  if (!demo && mode.mode === "business")
    return <BusinessFields tt={tt} set={set} creatorState={creatorState} media={media} ro={ro} />;
  if (demo || mode.mode !== "direct")
    return (
      <div className="yt-fields" data-testid="tiktok-fields">
        <div className="flbl">TikTok</div>
        {mode.fallback ? (
          <div className="notice warn" style={{ margin: "6px 0 0" }} data-testid="tt-fallback">
            <Icon n="alert" />
            <div>{mode.message}</div>
          </div>
        ) : (
          <div className="faint" style={{ fontSize: 12, marginTop: 4 }} data-testid="tt-inbox-mode">
            Approving uploads the video to the TikTok app's inbox as a draft; you finish posting it
            in TikTok. Switch the account to Direct Post in Setup to post from here.
          </div>
        )}
      </div>
    );
  const { creator, error, loading } = creatorState ?? {};
  const choices = privacyChoices(tt, creator);
  const brandedPrivate = tt.privacyLevel === "SELF_ONLY";
  const label = commercialLabel(tt);
  const dur = durationIssue(media, creator);
  return (
    <div className="yt-fields" data-testid="tiktok-fields">
      <div className="flbl">TikTok · Direct Post</div>
      {loading && <div className="faint">Loading the TikTok account…</div>}
      {error && (
        <div className="notice bad" style={{ margin: "6px 0 0" }} data-testid="tt-creator-error">
          <Icon n="alert" />
          <div>TikTok says this account can't post right now: {error} Try again later.</div>
        </div>
      )}
      {creator && (
        <div className="row" style={{ gap: 8, marginTop: 6 }} data-testid="tt-creator">
          {creator.avatarUrl && (
            <img
              src={creator.avatarUrl}
              alt=""
              width={28}
              height={28}
              style={{ borderRadius: "50%" }}
            />
          )}
          <div>
            Posting to <b>{creator.nickname || creator.username}</b>
            {creator.username && <span className="faint"> @{creator.username}</span>}
          </div>
        </div>
      )}
      <label className="flbl" style={{ display: "block", marginTop: 8 }}>
        Who can view this video
        <select
          className="inp"
          style={{ width: "100%", marginTop: 4 }}
          value={tt.privacyLevel}
          disabled={ro || !creator}
          data-testid="tt-privacy"
          onChange={(e) => set({ privacyLevel: e.target.value })}
        >
          <option value="" disabled>
            Select who can view this post
          </option>
          {choices.map((c) => (
            <option key={c.value} value={c.value} disabled={c.disabled} title={c.title}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flbl" style={{ marginTop: 8 }}>
        Allow users to
      </div>
      <div className="row" style={{ gap: 14, flexWrap: "wrap", marginTop: 4 }}>
        {[
          ["allowComment", "Comment", creator?.commentDisabled, "tt-comment"],
          ["allowDuet", "Duet", creator?.duetDisabled, "tt-duet"],
          ["allowStitch", "Stitch", creator?.stitchDisabled, "tt-stitch"],
        ].map(([key, name, off, testid]) => (
          <Check
            key={key}
            label={name}
            testid={testid}
            checked={!off && tt[key]}
            disabled={ro || !creator || off}
            title={off ? `${name} is turned off in this account's TikTok settings` : undefined}
            onChange={(v) => set({ [key]: v })}
          />
        ))}
      </div>
      <div style={{ marginTop: 10 }}>
        <Check
          label="Disclose video content (commercial content)"
          testid="tt-commercial"
          checked={tt.commercialContent}
          disabled={ro}
          onChange={(v) =>
            set(
              v
                ? { commercialContent: true }
                : { commercialContent: false, yourBrand: false, brandedContent: false },
            )
          }
        />
        {tt.commercialContent && (
          <div style={{ margin: "6px 0 0 22px", display: "grid", gap: 4 }}>
            <div className="faint" style={{ fontSize: 11.5 }}>
              Turn on to disclose that this video promotes goods or services in exchange for
              something of value.
            </div>
            <Check
              label="Your brand: you are promoting yourself or your own business"
              testid="tt-your-brand"
              checked={tt.yourBrand}
              disabled={ro}
              onChange={(v) => set({ yourBrand: v })}
            />
            <Check
              label="Branded content: you are promoting another brand or a third party"
              testid="tt-branded"
              checked={tt.brandedContent}
              disabled={ro || brandedPrivate}
              title={brandedPrivate ? TT_BRANDED_PRIVATE_HINT : undefined}
              onChange={(v) => set({ brandedContent: v })}
            />
            {label && (
              <div className="faint" style={{ fontSize: 11.5 }} data-testid="tt-commercial-label">
                {label}
              </div>
            )}
            {!tt.yourBrand && !tt.brandedContent && (
              <div className="faint" style={{ fontSize: 11.5 }} data-testid="tt-disclosure-hint">
                {TT_DISCLOSURE_HINT}
              </div>
            )}
          </div>
        )}
      </div>
      <div style={{ marginTop: 8 }}>
        <Check
          label="AI-generated content"
          testid="tt-aigc"
          checked={tt.isAigc}
          disabled={ro}
          onChange={(v) => set({ isAigc: v })}
        />
      </div>
      {dur && (
        <div className="notice warn" style={{ margin: "8px 0 0" }} data-testid="tt-duration">
          <Icon n="alert" />
          <div>{dur}</div>
        </div>
      )}
      <div className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
        {TT_PROCESSING_NOTE} Nothing is posted until you approve.
      </div>
      <div
        className="faint"
        style={{ fontSize: 11.5, marginTop: 4 }}
        data-testid="tt-unaudited-note"
      >
        Until TikTok audits this app, the TikTok account must be set to private when posting and
        only “Only me” works.
      </div>
    </div>
  );
}
