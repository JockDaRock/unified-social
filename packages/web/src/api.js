import { setMaxUpload } from "./lib/media.js";
// Thin client for the local /v1 API. The UI never touches the DB directly, so a future
// React Native app can reuse the same contract.

function apiBaseUrl() {
  const runtime = globalThis.__UNIFIED_SOCIAL_CONFIG__?.apiBaseUrl;
  const raw = String(runtime ?? import.meta.env.VITE_API_BASE_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!raw) return "/v1";
  let parsed;
  try {
    parsed = new URL(raw, globalThis.location?.origin ?? "http://127.0.0.1");
  } catch {
    throw new Error("Unified Social apiBaseUrl is not a valid URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error("Unified Social apiBaseUrl must be an HTTP(S) URL without credentials");
  if (parsed.search || parsed.hash)
    throw new Error("Unified Social apiBaseUrl must not contain a query or fragment");
  return raw;
}

const API_BASE_URL = apiBaseUrl();
export const apiUrl = (path) => `${API_BASE_URL}${path}`;
export const serviceUrl = apiUrl;

const TOKEN_KEY = "unified-social.token";
/** Network mode: a paired device's token (from POST /v1/pairing/claim), kept on that device. */
export const DEVICE_TOKEN_KEY = "unified-social.device-token";
const WS_KEY = "unified-social.workspace";
export const WORKSPACE_HEADER = "x-unified-social-workspace";

/** The workspace this tab acts in (sent as X-Unified-Social-Workspace on every request). */
export const getWorkspaceId = () => {
  const v = Number(localStorage.getItem(WS_KEY));
  return Number.isInteger(v) && v > 0 ? v : null;
};
export const setWorkspaceId = (id) =>
  id ? localStorage.setItem(WS_KEY, String(id)) : localStorage.removeItem(WS_KEY);

/**
 * OAuth callbacks land on #/setup/<platform>?discovery=N&workspace=W: adopt that workspace so the
 * account picker opens in the workspace the connection was started from.
 */
export function initWorkspaceFromHash() {
  const q = window.location.hash.split("?")[1];
  const w = q ? Number(new URLSearchParams(q).get("workspace")) : 0;
  if (Number.isInteger(w) && w > 0) setWorkspaceId(w);
}

/**
 * Read the one-time token from the URL fragment (#token=...) and keep it for this tab.
 * sessionStorage is per tab + origin, so OAuth redirects back to http://127.0.0.1:PORT in the
 * same tab keep the token.
 */
export function initToken() {
  initWorkspaceFromHash();
  const m = window.location.hash.match(/token=([^&]+)/);
  if (m) {
    sessionStorage.setItem(TOKEN_KEY, decodeURIComponent(m[1]));
    history.replaceState(null, "", window.location.pathname + "#/setup");
  }
  return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(DEVICE_TOKEN_KEY);
}

/**
 * Signed-in users (cookie session): the CSRF token sent as X-CSRF-Token on every write. Kept in
 * sessionStorage for this tab; the session itself is an httpOnly cookie the page never sees.
 */
const CSRF_KEY = "unified-social.csrf";
export const setCsrf = (t) =>
  t ? sessionStorage.setItem(CSRF_KEY, t) : sessionStorage.removeItem(CSRF_KEY);
const getCsrf = () => sessionStorage.getItem(CSRF_KEY);
/** True when this tab uses a bearer token (PC link or paired device) rather than a sign-in. */
export const hasBearer = () =>
  Boolean(sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(DEVICE_TOKEN_KEY));

/** The cookie session for this browser, or null (also stores its CSRF token). */
export async function loadSession() {
  try {
    const res = await fetch(apiUrl("/auth/session"), { credentials: "include" });
    if (!res.ok) return null;
    const s = await res.json();
    if (s.kind !== "session") return null;
    setCsrf(s.csrf);
    return s;
  } catch {
    return null;
  }
}

export async function signOut() {
  await api("/auth/logout", { method: "POST" }).catch(() => {});
  setCsrf(null);
  sessionStorage.removeItem(TOKEN_KEY);
  window.location.hash = "#/";
  window.location.reload();
}

export const setDeviceToken = (t) =>
  t ? localStorage.setItem(DEVICE_TOKEN_KEY, t) : localStorage.removeItem(DEVICE_TOKEN_KEY);

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

const authHeaders = () => {
  const session = sessionStorage.getItem(TOKEN_KEY);
  const device = session ? null : localStorage.getItem(DEVICE_TOKEN_KEY);
  const token = session ?? device;
  const ws = getWorkspaceId();
  return {
    device,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(ws ? { [WORKSPACE_HEADER]: String(ws) } : {}),
    },
  };
};

/**
 * `file` (a File/Blob) sends raw bytes with the file's own Content-Type (media uploads);
 * `body` sends JSON.
 */
export async function api(path, { method = "GET", body, file } = {}) {
  const { device, headers } = authHeaders();
  const csrf = !headers.authorization && method !== "GET" ? getCsrf() : null;
  const res = await fetch(apiUrl(path), {
    method,
    credentials: "include",
    headers: {
      ...headers,
      ...(csrf ? { "x-csrf-token": csrf } : {}),
      ...(file
        ? { "content-type": file.type || "application/octet-stream" }
        : body !== undefined
          ? { "content-type": "application/json" }
          : {}),
    },
    body: file ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && device) {
    // This device was revoked on the PC: forget the token and show the pairing screen again.
    setDeviceToken(null);
    window.location.reload();
  }
  if (res.status === 401 && !headers.authorization && getCsrf() && !path.startsWith("/auth/")) {
    // The session ended (signed out elsewhere, expired, or the account was disabled).
    setCsrf(null);
    window.location.reload();
  }
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

/** Upload a File to the PC's media store (works from paired LAN devices too). */
export const uploadMedia = (file) =>
  api(`/media/upload?name=${encodeURIComponent(file.name || "upload")}`, {
    method: "POST",
    file,
  });

let mediaLimitsCache;
/** Installation media caps (4 GB videos by default). */
export function mediaLimits() {
  if (!mediaLimitsCache)
    mediaLimitsCache = api("/media/limits")
      .then((l) => {
        setMaxUpload(l);
        return l;
      })
      .catch(() => null);
  return mediaLimitsCache;
}

const blobUrls = new Map();
/** Object URL for an uploaded file (fetched with auth, cached for this tab). */
export function mediaUrl(mediaId) {
  if (!blobUrls.has(mediaId)) {
    const { headers } = authHeaders();
    blobUrls.set(
      mediaId,
      fetch(apiUrl(`/media/${mediaId}/content`), { credentials: "include", headers }).then(
        async (res) => {
          if (!res.ok) throw new ApiError(res.status, {});
          return URL.createObjectURL(await res.blob());
        },
      ),
    );
    blobUrls.get(mediaId).catch(() => blobUrls.delete(mediaId));
  }
  return blobUrls.get(mediaId);
}
