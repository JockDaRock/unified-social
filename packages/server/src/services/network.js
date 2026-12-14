import crypto from "node:crypto";
import nodeOs from "node:os";
import { lanTls, fingerprintOf } from "../local-tls.js";
import { createAuthLimiter, lanAddresses, lanHostnames } from "../security.js";
import { badRequest, notFound } from "./http-errors.js";

export const FIREWALL_NOTE =
  "Windows: the first time network mode starts, Windows Defender Firewall asks whether to allow Node.js. Allow it on Private networks only (not Public). Unified Social never changes firewall rules itself.";

const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O, 1/I/L
const CODE_LEN = 8;
const CODE_TTL_MS = 10 * 60_000;
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const normCode = (c) =>
  String(c ?? "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "");

/**
 * Network mode (LAN access): settings, the LAN listener's names and certificate, paired devices
 * and one-time pairing codes. The listener itself is started by startServer (index.js), which
 * replaces `controller.apply`.
 * @param {{ db: any, config: any, vault: any, audit: (e: object) => void, persistConfig: () => void, now?: () => Date, os?: { hostname: () => string, networkInterfaces: () => object } }} deps
 */
export function createNetworkService({
  db,
  config,
  vault,
  audit,
  persistConfig,
  now = () => new Date(),
  os = nodeOs,
}) {
  config.network ??= { enabled: false, port: 4780, plainHttp: false };
  const limiter = createAuthLimiter();
  /** `unified-social start --lan` (for this run only); null = follow the setting. */
  let override = null;
  const state = { status: "off", error: null, port: null, scheme: null, startedAt: null };
  let tlsCache = null;

  const effective = () => ({
    enabled: override?.enabled ?? Boolean(config.network.enabled),
    port: Number(override?.port ?? config.network.port ?? 4780),
    plainHttp: Boolean(override?.plainHttp ?? config.network.plainHttp),
    source: override?.enabled != null ? "flag" : "setting",
  });

  /** The PC's names for the certificate SANs and the Host allowlist (re-read each time). */
  function names() {
    let ips;
    try {
      ips = lanAddresses(os.networkInterfaces());
    } catch {
      ips = [];
    }
    const dns = lanHostnames(os.hostname());
    return {
      dns: [...dns, "localhost"],
      ips: [...ips, "127.0.0.1", "::1"],
      lanIps: ips,
      hostnames: dns,
    };
  }

  /** CA + server certificate with the current names (re-issued when they change). */
  function tls() {
    const n = names();
    const key = JSON.stringify([n.dns, n.ips]);
    if (!tlsCache || tlsCache.key !== key || new Date(tlsCache.value.notAfter) < now())
      tlsCache = { key, value: lanTls(vault, { dns: n.dns, ips: n.ips, now: now() }) };
    return tlsCache.value;
  }

  function urls() {
    const e = effective();
    if (state.status === "listening" && state.port) e.port = state.port;
    const scheme = e.plainHttp ? "http" : "https";
    const n = names();
    const hosts = [
      ...n.lanIps,
      ...n.hostnames.filter((h) => h.endsWith(".local")),
      ...n.hostnames.filter((h) => !h.endsWith(".local")),
    ];
    return hosts.map((h) => `${scheme}://${h}:${e.port}`);
  }

  function status() {
    const e = effective();
    if (state.status === "listening" && state.port) e.port = state.port;
    const n = names();
    let cert = null;
    if (!e.plainHttp) {
      try {
        const t = tls();
        cert = {
          caFingerprint: fingerprintOf(t.ca),
          serverFingerprint: fingerprintOf(t.leaf),
          notAfter: t.notAfter,
          caNotAfter: t.caNotAfter,
          dns: t.dns,
          ips: t.ips,
        };
      } catch (err) {
        cert = { error: String(err.message ?? err) };
      }
    }
    const base = urls();
    return {
      enabled: e.enabled,
      source: e.source,
      saved: {
        enabled: Boolean(config.network.enabled),
        port: Number(config.network.port ?? 4780),
        plainHttp: Boolean(config.network.plainHttp),
      },
      port: e.port,
      scheme: e.plainHttp ? "http" : "https",
      plainHttp: e.plainHttp,
      status: state.status,
      error: state.error,
      startedAt: state.startedAt,
      hostname: os.hostname(),
      lanIps: n.lanIps,
      hostnames: n.hostnames,
      urls: base,
      mcpUrls: base.map((u) => `${u}/v1/mcp`),
      localMcpUrl: `http://127.0.0.1:${config.port}/v1/mcp`,
      cert,
      lockedOut: limiter.locked().length,
      firewallNote: FIREWALL_NOTE,
      warnings: [
        ...(e.plainHttp
          ? [
              "Plain HTTP: tokens, agent keys and your data cross the network unencrypted. Anyone on the same network can read them. Use HTTPS unless you have a reason not to.",
            ]
          : []),
        ...(e.enabled && n.lanIps.length === 0
          ? ["No private LAN address found on this PC. Is it connected to a network?"]
          : []),
      ],
    };
  }

  const controller = {
    /** Start/stop/restart the LAN listener to match effective(); replaced by startServer. */
    apply: async () => status(),
  };

  async function update(body, principal) {
    const b = body ?? {};
    const next = { ...config.network };
    if (b.enabled !== undefined) next.enabled = Boolean(b.enabled);
    if (b.plainHttp !== undefined) next.plainHttp = Boolean(b.plainHttp);
    if (b.port !== undefined) {
      const p = Number(b.port);
      if (!Number.isInteger(p) || p < 1024 || p > 65535)
        throw badRequest("Port must be a whole number from 1024 to 65535");
      if (p === config.port || p === config.port + 1)
        throw badRequest(`Port ${p} is used by the local listeners. Pick another port.`);
      next.port = p;
    }
    config.network = next;
    override = null; // an explicit choice in the UI replaces `--lan` for this run
    persistConfig();
    audit({
      actor: principal.actor,
      action: "network.update",
      resource: "network",
      workspaceId: null,
      detail: { enabled: next.enabled, port: next.port, plainHttp: next.plainHttp },
    });
    await controller.apply();
    return status();
  }

  // ---- Pairing ---------------------------------------------------------------------------------

  function createPairingCode(principal) {
    const t = now();
    // One code at a time: a new code ends any earlier unused one.
    db.prepare(
      "UPDATE pairing_codes SET expires_at = ? WHERE used_at IS NULL AND expires_at > ?",
    ).run(t.toISOString(), t.toISOString());
    let code = "";
    for (let i = 0; i < CODE_LEN; i++)
      code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    const expiresAt = new Date(t.getTime() + CODE_TTL_MS).toISOString();
    db.prepare(
      "INSERT INTO pairing_codes (code_hash, created_at, expires_at) VALUES (?, ?, ?)",
    ).run(sha256(code), t.toISOString(), expiresAt);
    audit({
      actor: principal.actor,
      action: "network.pairing_code",
      resource: "network",
      workspaceId: null,
    });
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt };
  }

  /** Exchange a valid one-time code for a device token (shown once). Throws on a bad code. */
  function claim({ code, name, ip, userAgent }) {
    const c = normCode(code);
    const deviceName =
      String(name ?? "")
        .trim()
        .slice(0, 60) || "Device";
    const t = now().toISOString();
    const row =
      c.length === CODE_LEN
        ? db
            .prepare(
              "SELECT id FROM pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?",
            )
            .get(sha256(c), t)
        : null;
    if (!row)
      throw badRequest(
        "That pairing code is not valid. Codes work once and expire after 10 minutes: create a new one on the PC (Network access > Pair a device).",
      );
    const token = `usd_${crypto.randomBytes(32).toString("base64url")}`;
    const id = db.transaction(() => {
      const info = db
        .prepare(
          "INSERT INTO paired_devices (name, token_hash, created_at, created_ip, last_seen_at, last_ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          deviceName,
          sha256(token),
          t,
          ip ?? null,
          t,
          ip ?? null,
          String(userAgent ?? "").slice(0, 200) || null,
        );
      const deviceId = Number(info.lastInsertRowid);
      db.prepare("UPDATE pairing_codes SET used_at = ?, device_id = ? WHERE id = ?").run(
        t,
        deviceId,
        row.id,
      );
      return deviceId;
    })();
    audit({
      actor: `device:${id}`,
      action: "network.device_pair",
      resource: `device:${id}`,
      workspaceId: null,
      detail: { name: deviceName, ip: ip ?? null },
    });
    return { token, device: device(id) };
  }

  const toDevice = (r) =>
    r && {
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      createdIp: r.created_ip,
      lastSeenAt: r.last_seen_at,
      lastIp: r.last_ip,
      userAgent: r.user_agent,
      revokedAt: r.revoked_at,
    };
  const device = (id) => toDevice(db.prepare("SELECT * FROM paired_devices WHERE id = ?").get(id));

  /** Device for a bearer token (not revoked), updating last seen at most once a minute. */
  function deviceForToken(token, ip) {
    if (!token || !token.startsWith("usd_")) return null;
    const r = db
      .prepare("SELECT * FROM paired_devices WHERE token_hash = ? AND revoked_at IS NULL")
      .get(sha256(token));
    if (!r) return null;
    const t = now();
    if (!r.last_seen_at || t - new Date(r.last_seen_at) > 60_000 || (ip && ip !== r.last_ip))
      db.prepare("UPDATE paired_devices SET last_seen_at = ?, last_ip = ? WHERE id = ?").run(
        t.toISOString(),
        ip ?? r.last_ip,
        r.id,
      );
    return { id: r.id, name: r.name };
  }

  function listDevices() {
    return db
      .prepare("SELECT * FROM paired_devices ORDER BY revoked_at IS NOT NULL, id DESC")
      .all()
      .map(toDevice);
  }

  function revokeDevice(id, principal) {
    const r = db.prepare("SELECT * FROM paired_devices WHERE id = ?").get(id);
    if (!r) throw notFound(`Device ${id} not found`);
    if (!r.revoked_at)
      db.prepare("UPDATE paired_devices SET revoked_at = ? WHERE id = ?").run(
        now().toISOString(),
        id,
      );
    audit({
      actor: principal.actor,
      action: "network.device_revoke",
      resource: `device:${id}`,
      workspaceId: null,
      detail: { name: r.name },
    });
    return device(id);
  }

  /** Every workspace's agent key, for the Network access panel (owner only). */
  function agentKeys(workspaces) {
    return workspaces.map((w) => ({
      workspaceId: w.id,
      workspaceName: w.name,
      key: config.workspaceAgentTokens?.[String(w.id)] ?? null,
    }));
  }

  return {
    state,
    controller,
    limiter,
    effective,
    names,
    tls,
    urls,
    status,
    update,
    setOverride: (o) => {
      override = o;
    },
    createPairingCode,
    claim,
    deviceForToken,
    listDevices,
    revokeDevice,
    agentKeys,
  };
}
