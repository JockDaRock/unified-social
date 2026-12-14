import fs from "node:fs";
import net from "node:net";
import { badRequest } from "./http-errors.js";

/**
 * Internet mode: explicit opt-in, HTTPS required (its own certificate files, or a trusted reverse
 * proxy / tunnel that terminates HTTPS), a public URL whose Host and Origin every request must
 * match. Only signed-in users and personal tokens work there (see docs/NETWORK.md).
 */
export function createInternetService({ config, audit, persistConfig }) {
  config.internet ??= {};
  const state = { status: "off", error: null, startedAt: null, port: null };
  const cfg = () => ({
    enabled: false,
    port: 4781,
    bindHost: "127.0.0.1",
    publicUrl: "",
    uiUrl: "",
    trustGatewayHttp: false,
    trustGatewayHost: false,
    trustedProxies: ["127.0.0.1", "::1"],
    tlsCertFile: null,
    tlsKeyFile: null,
    allowAgentKeys: false,
    ...config.internet,
  });

  /** Problems that keep internet mode from starting (empty = ready). */
  function problems(c = cfg()) {
    const out = [];
    let u = null;
    try {
      u = new URL(c.publicUrl);
    } catch {
      out.push("Set the public URL, for example https://social.example.com.");
    }
    if (u && u.protocol !== "https:") out.push("The public URL must start with https://.");
    if (u && (u.username || u.password || u.search || u.hash))
      out.push("The public URL must not contain credentials, a query, or a fragment.");
    if (c.uiUrl) {
      let ui = null;
      try {
        ui = new URL(c.uiUrl);
      } catch {
        out.push("The UI URL is not a valid URL.");
      }
      if (ui && ui.protocol !== "https:") out.push("The UI URL must start with https://.");
      if (ui && (ui.username || ui.password || ui.search || ui.hash))
        out.push("The UI URL must not contain credentials, a query, or a fragment.");
    }
    const direct = c.tlsCertFile || c.tlsKeyFile;
    if (direct && !(c.tlsCertFile && c.tlsKeyFile))
      out.push("Direct HTTPS needs both a certificate file and a key file.");
    if (!direct && !c.trustGatewayHttp && !(c.trustedProxies ?? []).length)
      out.push(
        "Without certificate files, list the reverse proxy / tunnel address in trustedProxies so its X-Forwarded-Proto: https is trusted.",
      );
    for (const ip of c.trustedProxies ?? [])
      if (!net.isIP(String(ip).split("/")[0]))
        out.push(`Trusted proxy "${ip}" is not an IP address.`);
    if (!Number.isInteger(c.port) || c.port < 1024 || c.port > 65535)
      out.push("Port must be 1024-65535.");
    if (c.port === config.port || c.port === config.network?.port)
      out.push("Use a port of its own (not the PC or LAN port).");
    return out;
  }

  function tls(c = cfg()) {
    if (!c.tlsCertFile) return null;
    return {
      cert: fs.readFileSync(c.tlsCertFile, "utf8"),
      key: fs.readFileSync(c.tlsKeyFile, "utf8"),
    };
  }

  function status() {
    const c = cfg();
    return {
      ...c,
      https: c.tlsCertFile ? "direct" : "proxy",
      status: state.status,
      error: state.error,
      startedAt: state.startedAt,
      listenPort: state.port,
      problems: c.enabled ? problems(c) : [],
      warnings: [
        "Internet mode puts the dashboard on the public internet. Use strong passwords, invite only people you trust, and keep the PC updated.",
        ...(c.allowAgentKeys
          ? [
              "Agent keys are accepted over the internet. Prefer personal tokens: they can be narrowed, expire and show when they were last used.",
            ]
          : []),
        ...(c.trustGatewayHttp
          ? [
              "Trusted gateway HTTP is enabled. The internet listener must be reachable only from your HTTPS-terminating gateway and cluster probes.",
            ]
          : []),
        ...(c.trustGatewayHost
          ? [
              "Trusted gateway Host rewriting is enabled. Only your gateway and cluster probes may reach the internet listener.",
            ]
          : []),
        ...(c.bindHost !== "127.0.0.1" && c.bindHost !== "::1" && !c.tlsCertFile
          ? [
              "The internet listener is bound beyond loopback without its own certificate; only your proxy should reach it. Bind it to 127.0.0.1 when the tunnel runs on this PC.",
            ]
          : []),
      ],
    };
  }

  function update(body, principal) {
    const next = { ...cfg(), ...body };
    if (body.trustedProxies)
      next.trustedProxies = body.trustedProxies.map((s) => String(s).trim()).filter(Boolean);
    if (next.publicUrl) next.publicUrl = String(next.publicUrl).trim().replace(/\/+$/, "");
    if (next.uiUrl) next.uiUrl = String(next.uiUrl).trim().replace(/\/+$/, "");
    if (next.enabled) {
      const bad = problems(next);
      if (bad.length) throw badRequest(bad.join(" "), { problems: bad });
      if (next.tlsCertFile) {
        try {
          tls(next);
        } catch (err) {
          throw badRequest(`Can't read the certificate or key file: ${err.code ?? err.message}`);
        }
      }
    }
    config.internet = next;
    persistConfig();
    audit({
      actor: principal.actor,
      action: "network.internet_update",
      detail: {
        enabled: next.enabled,
        publicUrl: next.publicUrl,
        uiUrl: next.uiUrl,
        trustGatewayHttp: next.trustGatewayHttp,
        trustGatewayHost: next.trustGatewayHost,
        port: next.port,
        https: next.tlsCertFile ? "direct" : "proxy",
      },
      workspaceId: null,
    });
    return status();
  }

  return {
    state,
    cfg,
    problems,
    tls,
    status,
    update,
    controller: { apply: async () => status() },
  };
}
