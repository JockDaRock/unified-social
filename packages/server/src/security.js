import crypto from "node:crypto";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** Hostname part of a Host header ("127.0.0.1:4777" -> "127.0.0.1"). */
export function hostnameOf(hostHeader = "") {
  if (hostHeader.startsWith("[")) return hostHeader.slice(0, hostHeader.indexOf("]") + 1);
  return hostHeader.split(":")[0];
}

/** Reject non-loopback Host headers (DNS-rebinding protection). */
export function isAllowedHost(hostHeader) {
  return LOOPBACK_HOSTS.has(hostnameOf(hostHeader));
}

/** Browsers send Origin on cross-site requests; only loopback origins are allowed. */
export function isAllowedOrigin(origin) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return (
      u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname === "::1" ? "[::1]" : u.hostname)
    );
  } catch {
    return false;
  }
}

/** Constant-time bearer token check. */
export function tokenMatches(header, expected) {
  if (!header || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

// ---- Network mode (LAN listener) -------------------------------------------------------------

const v4 = (ip) => ip.split(".").map(Number);
/** IPv4 text -> 32-bit number. */
const v4num = (ip) => v4(ip).reduce((n, b) => n * 256 + b, 0);
const inV4 = (ip, base, bits) =>
  Math.floor(v4num(ip) / 2 ** (32 - bits)) === Math.floor(v4num(base) / 2 ** (32 - bits));

/**
 * Private, link-local or loopback source address (the only callers the LAN listener accepts):
 * 10/8, 172.16/12, 192.168/16, 169.254/16, 127/8, ::1, fc00::/7 (ULA), fe80::/10, and those
 * IPv4 ranges written as IPv4-mapped IPv6 (::ffff:192.168.1.5). Carrier-grade NAT (100.64/10,
 * used by Tailscale) and public addresses are refused.
 */
export function isPrivateAddress(ip) {
  if (typeof ip !== "string" || !ip) return false;
  let a = ip.toLowerCase().split("%")[0];
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) a = mapped[1];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) {
    if (v4(a).some((b) => b > 255)) return false;
    return (
      inV4(a, "10.0.0.0", 8) ||
      inV4(a, "172.16.0.0", 12) ||
      inV4(a, "192.168.0.0", 16) ||
      inV4(a, "169.254.0.0", 16) ||
      inV4(a, "127.0.0.0", 8)
    );
  }
  if (!a.includes(":")) return false;
  if (a === "::1") return true;
  const first = parseInt(a.split(":")[0] || "0", 16);
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/**
 * The PC's LAN addresses for the certificate and the printed URLs: non-internal, private IPv4
 * addresses from os.networkInterfaces() (virtual adapters such as WSL or Hyper-V included).
 * @param {Record<string, Array<{ address: string, family: string|number, internal: boolean }>>} ifaces
 */
export function lanAddresses(ifaces) {
  const out = [];
  for (const list of Object.values(ifaces ?? {}))
    for (const i of list ?? [])
      if (
        !i.internal &&
        (i.family === "IPv4" || i.family === 4) &&
        isPrivateAddress(i.address) &&
        !i.address.startsWith("169.254.")
      )
        out.push(i.address);
  return [...new Set(out)];
}

/** DNS names for the PC: its hostname and hostname.local (mDNS), lower case. */
export function lanHostnames(hostname) {
  const h = String(hostname ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(h)) return [];
  return [h, `${h}.local`];
}

/**
 * Host and Origin checks for the LAN listener: loopback names plus the PC's LAN IPs and
 * hostnames. Used only by the LAN listener; the loopback listener keeps isAllowedHost.
 * @param {{ names: () => string[], scheme: () => "https"|"http" }} o
 */
export function lanHostCheck({ names, scheme }) {
  const allowed = () => new Set([...LOOPBACK_HOSTS, ...names().map((n) => n.toLowerCase())]);
  return {
    host: (hostHeader) => {
      const h = hostnameOf(String(hostHeader ?? "").toLowerCase());
      return allowed().has(h);
    },
    origin: (origin) => {
      if (!origin) return true;
      try {
        const u = new URL(origin);
        const h = u.hostname.startsWith("[")
          ? u.hostname
          : u.hostname.includes(":")
            ? `[${u.hostname}]`
            : u.hostname;
        return u.protocol === `${scheme()}:` && allowed().has(h.toLowerCase());
      } catch {
        return false;
      }
    },
  };
}

/**
 * Failed-auth limiter for the LAN listener: after `max` failures from one address within
 * `windowMs`, that address is locked out for `lockMs` (HTTP 429 with Retry-After).
 * @param {{ max?: number, windowMs?: number, lockMs?: number, now?: () => number }} [o]
 */
export function createAuthLimiter({
  max = 20,
  windowMs = 10 * 60_000,
  lockMs = 15 * 60_000,
  now = () => Date.now(),
} = {}) {
  const byIp = new Map();
  const entry = (ip) => {
    const t = now();
    let e = byIp.get(ip);
    if (!e || (t - e.first > windowMs && !(e.lockedUntil > t))) {
      e = { first: t, count: 0, lockedUntil: 0 };
      byIp.set(ip, e);
    }
    return e;
  };
  return {
    /** Seconds until the address may try again, or 0. */
    retryAfter(ip) {
      const e = byIp.get(ip);
      const left = e ? e.lockedUntil - now() : 0;
      return left > 0 ? Math.ceil(left / 1000) : 0;
    },
    fail(ip) {
      const e = entry(ip);
      e.count += 1;
      if (e.count >= max) e.lockedUntil = now() + lockMs;
    },
    locked: () => [...byIp.entries()].filter(([, e]) => e.lockedUntil > now()).map(([ip]) => ip),
    reset: () => byIp.clear(),
  };
}
