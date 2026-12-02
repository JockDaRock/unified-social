import crypto from "node:crypto";
import https from "node:https";
import net from "node:net";
import { isAllowedHost } from "./security.js";

/**
 * A self-signed certificate for https://localhost, built with node:crypto only (no extra
 * dependencies). Used by the local https listener that receives OAuth redirects for connectors
 * whose platform wants an https redirect URL (Instagram Login). The browser warns once because
 * nobody vouches for this certificate; that is expected for a loopback-only listener.
 */

// ---- Minimal DER encoder ---------------------------------------------------------------------
const len = (n) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...items) => tlv(0x30, Buffer.concat(items));
const set = (...items) => tlv(0x31, Buffer.concat(items));
const int = (buf) => tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
const oid = (dotted) => {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = n >> 7; v > 0; v >>= 7) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = (s) => tlv(0x0c, Buffer.from(s, "utf8"));
const octets = (buf) => tlv(0x04, buf);
const bits = (buf) => tlv(0x03, Buffer.concat([Buffer.from([0]), buf]));
const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const ctx = (n, body, constructed = true) => tlv((constructed ? 0xa0 : 0x80) | n, body);
const time = (d) => {
  // UTCTime for years before 2050, GeneralizedTime after (RFC 5280 4.1.2.5).
  const s = d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(s.slice(2))) : tlv(0x18, Buffer.from(s));
};

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

/** 4 or 16 address bytes for an iPAddress SAN (IPv4 or IPv6 text). */
export function ipBytes(ip) {
  if (net.isIPv4(ip)) return Buffer.from(ip.split(".").map(Number));
  if (!net.isIPv6(ip)) throw new Error(`Not an IP address: ${ip}`);
  let text = ip.split("%")[0];
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4[1].split(".").map(Number);
    text =
      text.slice(0, -v4[1].length) +
      `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.includes("::") ? text.split("::") : [text, null];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g || "0", 16), i * 2));
  return out;
}

const keyId = (spki) => crypto.createHash("sha1").update(spki).digest();
const pem = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString("base64")
    .match(/.{1,64}/g)
    .join("\n")}\n-----END CERTIFICATE-----\n`;

/**
 * Build one X.509 v3 certificate (ECDSA P-256, SHA-256).
 *  - `issuer` omitted: self-signed.
 *  - `ca: true`: a CA certificate (keyCertSign) without SANs.
 *  - otherwise a TLS server certificate with `dns` and `ips` as subjectAltNames.
 * @param {{ now?: Date, days?: number, commonName: string, dns?: string[], ips?: string[], ca?: boolean, issuer?: { commonName: string, key: string, cert: string } }} o
 * @returns {{ key: string, cert: string, notAfter: string }}
 */
export function generateCertificate({
  now = new Date(),
  days = 397,
  commonName,
  dns = [],
  ips = [],
  ca = false,
  issuer,
}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const nameOf = (cn) => seq(set(seq(oid("2.5.4.3"), utf8(cn))));
  const subject = nameOf(commonName);
  const issuerName = issuer ? nameOf(issuer.commonName) : subject;
  const signingKey = issuer ? crypto.createPrivateKey(issuer.key) : privateKey;
  const issuerSpki = issuer
    ? crypto.createPublicKey(issuer.key).export({ type: "spki", format: "der" })
    : spki;
  const notBefore = new Date(now.getTime() - 3600_000);
  const notAfter = new Date(now.getTime() + days * 86400_000);
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const ext = [
    // basicConstraints (critical): CA or end entity
    seq(oid("2.5.29.19"), bool(true), octets(ca ? seq(bool(true), int(Buffer.from([0]))) : seq())),
    // keyUsage (critical): CA = keyCertSign + cRLSign (+ digitalSignature); leaf = digitalSignature
    seq(
      oid("2.5.29.15"),
      bool(true),
      octets(tlv(0x03, ca ? Buffer.from([0x01, 0x86]) : Buffer.from([0x07, 0x80]))),
    ),
    seq(oid("2.5.29.14"), octets(octets(keyId(spki)))), // subjectKeyIdentifier
  ];
  if (issuer) ext.push(seq(oid("2.5.29.35"), octets(seq(ctx(0, keyId(issuerSpki), false))))); // authorityKeyIdentifier
  if (!ca) {
    ext.push(seq(oid("2.5.29.37"), octets(seq(oid("1.3.6.1.5.5.7.3.1"))))); // extKeyUsage: serverAuth
    const san = seq(
      ...dns.map((d) => ctx(2, Buffer.from(d), false)), // dNSName
      ...ips.map((ip) => ctx(7, ipBytes(ip), false)), // iPAddress
    );
    ext.push(seq(oid("2.5.29.17"), octets(san))); // subjectAltName
  }
  const tbs = seq(
    ctx(0, int(Buffer.from([2]))), // v3
    int(serial),
    ECDSA_SHA256,
    issuerName,
    seq(time(notBefore), time(notAfter)),
    subject,
    spki,
    ctx(3, seq(...ext)),
  );
  const signature = crypto.sign("sha256", tbs, signingKey); // DER-encoded ECDSA signature
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: pem(seq(tbs, ECDSA_SHA256, bits(signature))),
    notAfter: notAfter.toISOString(),
  };
}

/**
 * @param {{ now?: Date, days?: number, commonName?: string }} [opts]
 * @returns {{ key: string, cert: string, notAfter: string }} PEM strings
 */
export function generateSelfSignedCert({
  now = new Date(),
  days = 397,
  commonName = "localhost",
} = {}) {
  return generateCertificate({
    now,
    days,
    commonName,
    dns: ["localhost"],
    ips: ["127.0.0.1", "::1"],
  });
}

const KEY_ID = "local-tls:localhost:key";
const CERT_ID = "local-tls:localhost:cert";

/**
 * The persisted certificate (key in the encrypted vault, under its own ids), created on first
 * use and renewed 30 days before it expires. Never touches other vault secrets.
 */
export function localTls(vault, now = new Date()) {
  const key = vault.get(KEY_ID);
  const certJson = vault.get(CERT_ID);
  if (key && certJson) {
    const { cert, notAfter } = JSON.parse(certJson);
    if (new Date(notAfter).getTime() - now.getTime() > 30 * 86400_000)
      return { key, cert, notAfter };
  }
  const fresh = generateSelfSignedCert({ now });
  vault.put(fresh.key, KEY_ID);
  vault.put(JSON.stringify({ cert: fresh.cert, notAfter: fresh.notAfter }), CERT_ID);
  return fresh;
}

const LAN_CA_KEY = "local-tls:lan-ca:key";
const LAN_CA_CERT = "local-tls:lan-ca:cert";
const LAN_KEY = "local-tls:lan:key";
const LAN_CERT = "local-tls:lan:cert";

/** SHA-256 fingerprint as shown by browsers and Keychain ("AB:CD:..."). */
export function fingerprintOf(certPem) {
  return new crypto.X509Certificate(certPem).fingerprint256;
}

/**
 * TLS material for the LAN listener (network mode). A local CA ("Unified Social local CA",
 * 10 years) is created once; you trust it once on each device. The server certificate is issued by
 * it with the PC's names and LAN IPs as SANs and is re-issued (same CA, so nothing to re-trust)
 * when those change or 30 days before it expires. Keys stay in the encrypted vault.
 * @param {any} vault
 * @param {{ dns: string[], ips: string[], now?: Date }} names
 * @returns {{ key: string, cert: string, notAfter: string, ca: string, caNotAfter: string, dns: string[], ips: string[] }}
 */
export function lanTls(vault, { dns, ips, now = new Date() }) {
  const soon = (iso, days) => new Date(iso).getTime() - now.getTime() < days * 86400_000;
  let caKey = vault.get(LAN_CA_KEY);
  let caInfo = vault.get(LAN_CA_CERT) ? JSON.parse(vault.get(LAN_CA_CERT)) : null;
  if (!caKey || !caInfo || soon(caInfo.notAfter, 60)) {
    const fresh = generateCertificate({
      now,
      days: 3650,
      commonName: "Unified Social local CA",
      ca: true,
    });
    caKey = fresh.key;
    caInfo = { cert: fresh.cert, notAfter: fresh.notAfter };
    vault.put(caKey, LAN_CA_KEY);
    vault.put(JSON.stringify(caInfo), LAN_CA_CERT);
    vault.delete?.(LAN_CERT); // force a new server certificate under the new CA
  }
  const want = { dns: [...new Set(dns)].sort(), ips: [...new Set(ips)].sort() };
  const leafJson = vault.get(LAN_CERT);
  const leafKey = vault.get(LAN_KEY);
  let leaf = leafJson ? JSON.parse(leafJson) : null;
  const same =
    leaf &&
    leafKey &&
    leaf.caFingerprint === fingerprintOf(caInfo.cert) &&
    JSON.stringify(leaf.dns) === JSON.stringify(want.dns) &&
    JSON.stringify(leaf.ips) === JSON.stringify(want.ips) &&
    !soon(leaf.notAfter, 30);
  let key = leafKey;
  if (!same) {
    const fresh = generateCertificate({
      now,
      days: 397, // Apple platforms reject TLS server certificates valid for longer than 398 days
      commonName: want.dns[0] ?? "localhost",
      dns: want.dns,
      ips: want.ips,
      issuer: { commonName: "Unified Social local CA", key: caKey, cert: caInfo.cert },
    });
    key = fresh.key;
    leaf = {
      cert: fresh.cert,
      notAfter: fresh.notAfter,
      dns: want.dns,
      ips: want.ips,
      caFingerprint: fingerprintOf(caInfo.cert),
    };
    vault.put(key, LAN_KEY);
    vault.put(JSON.stringify(leaf), LAN_CERT);
  }
  return {
    key,
    // Send the CA after the server certificate so clients can build the chain.
    cert: leaf.cert + caInfo.cert,
    leaf: leaf.cert,
    notAfter: leaf.notAfter,
    ca: caInfo.cert,
    caNotAfter: caInfo.notAfter,
    dns: leaf.dns,
    ips: leaf.ips,
  };
}

/**
 * Loopback-only https listener that forwards OAuth redirects to the main http server's callback
 * route (same path and query), so state checking and token exchange stay in one place.
 * Anything else gets 404. Binds 127.0.0.1 and, when available, ::1.
 * @param {{ port: number, targetPort: number, paths: string[], tls: { key: string, cert: string }, logger?: Console }} opts
 * @returns {Promise<{ port: number, close: () => Promise<void>, servers: https.Server[] }>}
 */
export async function startHttpsRedirectListener({
  port,
  targetPort,
  paths,
  tls,
  logger = console,
}) {
  const allowed = new Set(paths);
  const handler = (req, res) => {
    const u = new URL(req.url, "https://localhost");
    if (req.method !== "GET" || !allowed.has(u.pathname) || !isAllowedHost(req.headers.host)) {
      res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
      return;
    }
    res
      .writeHead(302, {
        location: `http://127.0.0.1:${targetPort}${u.pathname}${u.search}`,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      })
      .end();
  };
  const servers = [];
  const listen = (host) =>
    new Promise((resolve, reject) => {
      const s = https.createServer({ key: tls.key, cert: tls.cert }, handler);
      s.once("error", reject);
      s.listen(port, host, () => {
        servers.push(s);
        resolve(s);
      });
    });
  await listen("127.0.0.1");
  try {
    await listen("::1");
  } catch (err) {
    logger.info?.(`[https] ::1 not available (${err.code ?? err.message}); using 127.0.0.1 only`);
  }
  return {
    port: servers[0].address().port,
    servers,
    close: () => Promise.all(servers.map((s) => new Promise((r) => s.close(() => r())))),
  };
}
