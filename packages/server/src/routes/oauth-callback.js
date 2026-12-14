/**
 * Provider redirect targets under /v1; the browser arrives here from Meta/X without our token.
 * Safety: a request is accepted only with a single-use, unexpired `state` we issued. On success the
 * browser is sent back to the UI on 127.0.0.1 (same tab, so the UI's session token is still there),
 * or to the public address when the sign-in was started there (internet mode).
 */
export async function oauthCallbackRoutes(app, { svc }) {
  for (const id of svc.connectors.keys()) {
    const path = `/v1${svc.connectors.get(id).redirect.path}`;
    const paths = path.endsWith("/") ? [path, path.slice(0, -1)] : [path, `${path}/`];
    // On the internet-mode listener the platform returned to the public redirect URI, and the
    // browser goes back to the public address.
    const viaPublic = app.listenerMode === "internet";
    const back = () => (viaPublic ? app.uiUrl.href.replace(/\/+$/, "") : svc.baseUrl());
    const handler = async (req, reply) => {
      reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
      try {
        const { redirectTo } = await svc.connections.handleCallback(id, req.query ?? {}, {
          viaPublic,
        });
        return reply.redirect(redirectTo, 302);
      } catch (err) {
        svc.audit({
          actor: "user",
          action: "oauth.callback_failed",
          resource: `connector:${id}`,
          detail: { message: err.message, kind: err.kind ?? null },
        });
        const msg = encodeURIComponent(String(err.message).slice(0, 300));
        return reply.redirect(`${back()}/#/setup/${id}?error=${msg}`, 302);
      }
    };
    for (const p of [...new Set(paths)]) app.get(p, { schema: { hide: true } }, handler);
  }
}
