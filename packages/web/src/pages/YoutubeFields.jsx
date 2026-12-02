import { YT_CATEGORIES, isYouTubeShort, shortsWarning, willBeShort } from "../lib/youtube.js";

/**
 * Per-platform YouTube fields shown in the post modal.
 * Made for Kids defaults to No; synthetic/altered disclosure defaults to off.
 * Shorts: auto-detect (vertical or square, ≤3 min) plus an explicit toggle that warns
 * when the video does not qualify. Community posts are not available via the API.
 */
export function YoutubeFields({ yt, setYt, media, ro, testid = "youtube-fields" }) {
  const video = (media ?? []).find((m) => m.type === "video");
  const images = (media ?? []).filter((m) => m.type === "image" && m.mediaId);
  const detected = isYouTubeShort(media);
  const asShort = willBeShort(yt, media);
  const warn = shortsWarning(yt, media);
  const set = (patch) => setYt({ ...yt, ...patch });
  return (
    <div className="yt-fields" data-testid={testid}>
      <div className="flbl">YouTube</div>
      <label className="flbl" style={{ display: "block", marginTop: 8 }}>
        Title
        <input
          className="inp"
          style={{ width: "100%", marginTop: 4 }}
          value={yt.title}
          readOnly={ro}
          maxLength={100}
          placeholder="Required — shown on YouTube"
          data-testid="yt-title"
          onChange={(e) => set({ title: e.target.value })}
        />
        <span className="faint" style={{ fontSize: 11 }}>
          {yt.title.length}/100
        </span>
      </label>
      <label className="flbl" style={{ display: "block", marginTop: 8 }}>
        Tags
        <input
          className="inp"
          style={{ width: "100%", marginTop: 4 }}
          value={yt.tags}
          readOnly={ro}
          placeholder="comma-separated"
          data-testid="yt-tags"
          onChange={(e) => set({ tags: e.target.value })}
        />
      </label>
      <div className="row" style={{ gap: 12, marginTop: 8, flexWrap: "wrap" }}>
        <label className="flbl" style={{ flex: "1 1 140px" }}>
          Category
          <select
            className="inp"
            style={{ width: "100%", marginTop: 4 }}
            value={yt.categoryId}
            disabled={ro}
            data-testid="yt-category"
            onChange={(e) => set({ categoryId: e.target.value })}
          >
            {YT_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        <label className="flbl" style={{ flex: "1 1 140px" }}>
          Privacy
          <select
            className="inp"
            style={{ width: "100%", marginTop: 4 }}
            value={yt.privacy}
            disabled={ro}
            data-testid="yt-privacy"
            onChange={(e) => set({ privacy: e.target.value })}
          >
            <option value="public">Public</option>
            <option value="unlisted">Unlisted</option>
            <option value="private">Private</option>
          </select>
        </label>
      </div>
      <label className="row" style={{ gap: 8, marginTop: 10, alignItems: "flex-start" }}>
        <input
          type="checkbox"
          checked={yt.madeForKids === true}
          disabled={ro}
          data-testid="yt-made-for-kids"
          onChange={(e) => set({ madeForKids: e.target.checked })}
        />
        <span>
          Made for kids
          <div className="faint" style={{ fontSize: 11.5 }}>
            Defaults to No. Required by YouTube; we send selfDeclaredMadeForKids only when this is
            checked.
          </div>
        </span>
      </label>
      <label className="row" style={{ gap: 8, marginTop: 8, alignItems: "flex-start" }}>
        <input
          type="checkbox"
          checked={yt.containsSyntheticMedia === true}
          disabled={ro}
          data-testid="yt-synthetic"
          onChange={(e) => set({ containsSyntheticMedia: e.target.checked })}
        />
        <span>
          Altered or synthetic content
          <div className="faint" style={{ fontSize: 11.5 }}>
            Off by default. Turn on if the video is realistically altered or generated.
          </div>
        </span>
      </label>
      <div style={{ marginTop: 10 }} data-testid="yt-shorts">
        <div className="flbl">Shorts</div>
        <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 4 }}>
          {[
            ["auto", "Auto-detect"],
            [true, "Post as a Short"],
            [false, "Long-form"],
          ].map(([val, label]) => (
            <label key={String(val)} className="row" style={{ gap: 6 }}>
              <input
                type="radio"
                name="yt-shorts"
                checked={yt.shorts === val}
                disabled={ro}
                data-testid={`yt-shorts-${val}`}
                onChange={() => set({ shorts: val })}
              />
              {label}
            </label>
          ))}
        </div>
        <div
          className="faint"
          style={{ fontSize: 11.5, marginTop: 4 }}
          data-testid="yt-shorts-hint"
        >
          {video
            ? asShort
              ? "This will appear as a Short (square or vertical, 3 minutes or less)."
              : "This will appear as a long-form video."
            : "Add a video to detect whether it qualifies as a Short."}
          {yt.shorts === "auto" && video && detected !== asShort ? "" : ""}
        </div>
        {warn && (
          <div className="notice warn" style={{ marginTop: 8 }} data-testid="yt-shorts-warning">
            {warn}
          </div>
        )}
      </div>
      {images.length > 0 && (
        <label className="flbl" style={{ display: "block", marginTop: 10 }}>
          Custom thumbnail
          <select
            className="inp"
            style={{ width: "100%", marginTop: 4 }}
            value={yt.thumbnailMediaId}
            disabled={ro}
            data-testid="yt-thumbnail"
            onChange={(e) => set({ thumbnailMediaId: e.target.value })}
          >
            <option value="">None (YouTube will pick a frame)</option>
            {images.map((m) => (
              <option key={m.mediaId} value={m.mediaId}>
                {m.name || m.mediaId}
              </option>
            ))}
          </select>
        </label>
      )}
      <p
        className="faint"
        style={{ fontSize: 11.5, marginTop: 12 }}
        data-testid="yt-community-note"
      >
        Community posts are not available through YouTube’s API. Create those on YouTube itself.
        Live chat is not connected in this version.
      </p>
    </div>
  );
}
