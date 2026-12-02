import { useEffect, useState } from "react";
import { mediaUrl } from "../api.js";
import { Icon } from "../lib/icons.jsx";
import { isMissing, nameOf } from "../lib/media.js";
import { Notice } from "./common.jsx";

/** Display URL for a media item: uploads are fetched with auth; https URLs are used as is. */
export function useMediaSrc(item) {
  const id = item && !item.missing ? item.mediaId : null;
  const [loaded, setLoaded] = useState({ id: null, src: null });
  useEffect(() => {
    if (!id) return;
    let live = true;
    mediaUrl(id)
      .then((src) => live && setLoaded({ id, src }))
      .catch(() => live && setLoaded({ id, src: null }));
    return () => {
      live = false;
    };
  }, [id]);
  if (id) return loaded.id === id ? loaded.src : null;
  return item?.url ?? null;
}

/** Image or video element for a media item (falls back to an icon). */
export function MediaImg({ item, className, style }) {
  const src = useMediaSrc(item);
  if (!src) return <Icon n={item?.type === "video" ? "eye" : "img"} s={20} />;
  return item.type === "video" ? (
    <video src={src} className={className} style={style} muted playsInline preload="metadata" />
  ) : (
    <img src={src} alt={item.altText ?? ""} className={className} style={style} />
  );
}

/** "Media missing" card: the file isn't on the PC (e.g. a path on the agent's Mac). */
export function MissingMedia({ item, onReplace, ro, compact, testid }) {
  return (
    <div
      className={`mmissing ${compact ? "compact" : ""}`}
      title={`File isn’t on this PC: ${item.path ?? item.name ?? item.mediaId}`}
      data-testid={testid}
    >
      <Icon n="alert" s={compact ? 16 : 22} />
      <b>Media missing</b>
      {!compact && (
        <span className="faint">
          File isn’t on this PC:
          <br />
          <code>{item.path ?? nameOf(item)}</code>
        </span>
      )}
      {!ro && onReplace && (
        <button className="btn sm" onClick={onReplace} type="button">
          <Icon n="upload" s={12} />
          Replace
        </button>
      )}
    </div>
  );
}

export { isMissing };

/**
 * Public media links status: Instagram downloads uploaded images (and Instagram Login videos)
 * from this installation's public address, so it only works when internet mode is on.
 */
export function PublicMediaStatus({ status }) {
  if (!status) return null;
  const hours = Math.round((status.ttlMinutes / 60) * 10) / 10;
  return status.available ? (
    <Notice kind="ok" testid="public-media-status">
      Instagram media links are on: uploaded images and videos are shared with Instagram through a
      temporary link at <code>{status.baseUrl}</code> when a post publishes. Links last up to{" "}
      {hours} h and are revoked once Instagram has the file.
    </Notice>
  ) : (
    <Notice kind="warn" testid="public-media-status">
      Instagram can't get uploaded images yet: {status.reason}. Instagram downloads media from a
      public web address. Options: (1) turn on internet mode with your public https address (Network
      access) so uploads are shared through a temporary link when a post publishes; or (2) upload
      the media somewhere public yourself and put its public https URL on the post (JPEG for images,
      up to 8 MB). Posts that already use public URLs work either way.
    </Notice>
  );
}
