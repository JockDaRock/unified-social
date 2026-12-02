/**
 * `start --lan [--lan-port N] [--lan-http]` -> the startServer `lan` override for this run
 * (`--no-lan` forces network mode off for this run). Null = follow the saved setting.
 * @param {Record<string, string|boolean>} flags
 */
export function lanOptions(flags) {
  const lan = flags.lan;
  if (lan === false) return { enabled: false };
  if (lan === undefined && flags["lan-port"] === undefined && flags["lan-http"] === undefined)
    return null;
  const o = { enabled: true };
  const port = flags["lan-port"] ?? (typeof lan === "string" && /^\d+$/.test(lan) ? lan : null);
  if (port != null && port !== true) {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1024 || p > 65535)
      throw new Error(`--lan-port must be a whole number from 1024 to 65535 (got ${port})`);
    o.port = p;
  }
  if (flags["lan-http"] !== undefined) o.plainHttp = flags["lan-http"] !== false;
  return o;
}

/**
 * Lines printed at start-up about network mode (status from svc.network.status()).
 * @param {any} s
 */
export function lanBanner(s) {
  if (!s.enabled) return [];
  const out = [""];
  if (s.status !== "listening") {
    out.push(`Network mode: FAILED to start on port ${s.port}: ${s.error}`);
    return out;
  }
  out.push(
    `Network mode is ON (${s.source === "flag" ? "--lan" : "saved setting"}). Other devices on your network can open:`,
  );
  if (s.urls.length === 0) out.push("  (no private LAN address found on this PC)");
  for (const u of s.urls) out.push(`  ${u}/`);
  if (s.mcpUrls.length) out.push(`MCP over HTTP: ${s.mcpUrls[0]}  (Bearer <workspace agent key>)`);
  if (s.plainHttp) {
    out.push(
      "WARNING: plain HTTP (--lan-http). Tokens, agent keys and your data cross the network unencrypted.",
    );
  } else if (s.cert) {
    out.push(`Certificate: local CA "Unified Social local CA"`);
    out.push(`  CA SHA-256 fingerprint: ${s.cert.caFingerprint}`);
    out.push(
      `  Download it from any device: ${s.urls[0] ?? `https://<this-pc>:${s.port}`}/v1/network/cert.pem`,
    );
  }
  out.push("Pair a browser: open Network access on this PC and create a pairing code.");
  out.push(
    "Windows will ask to allow Node.js through the firewall: allow it on Private networks only.",
  );
  return out;
}
