# Cisco DevNet split deployment

This topology serves the React dashboard from a private S3 bucket through CloudFront and runs the API/background workers as one Kubernetes pod. Staging currently uses:

- UI: `https://testing-developer.cisco.com/analytics/unified-social/`
- Backend public base: `https://devnet-testing.cisco.com/v1/unified-social`
- Browser REST base: `https://devnet-testing.cisco.com/v1/unified-social`
- OAuth callbacks: `https://devnet-testing.cisco.com/v1/unified-social/oauth/<provider>/callback`

These hostnames are environment configuration, not image or bundle constants. Everything is built from `deploy/` into `build/`:

```text
deploy/environments/<name>.env   one file per environment (only local.env and example.env are committed)
deploy/kubernetes/*.yaml         workload, ConfigMap and Ingress templates; they name no host
deploy/docker/Dockerfile         backend image, the same for every environment
build/<name>/                    output of `npm run build` (gitignored)
```

## 0. Configure an environment (the only place URLs live)

Copy the template once per environment (the copies are gitignored):

```sh
cp deploy/environments/example.env deploy/environments/staging.env
```

Then set that environment's values, for example staging:

```sh
UNIFIED_SOCIAL_TARGET=kubernetes
UNIFIED_SOCIAL_INTERNET_URL=https://devnet-testing.cisco.com/v1/unified-social
UNIFIED_SOCIAL_UI_URL=https://testing-developer.cisco.com/analytics/unified-social
UNIFIED_SOCIAL_TRUSTED_PROXIES=127.0.0.1,10.0.0.0/8
UNIFIED_SOCIAL_IMAGE=shenuu/unified-social:0.2.4
UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP=true
UNIFIED_SOCIAL_TRUST_GATEWAY_HOST=true
```

Production works the same way with its own copy, e.g. `deploy/environments/production.env`.

## 1. Build

One command builds everything that depends on the environment:

```sh
npm run build -- deploy/environments/staging.env
```

It validates the file (HTTPS URLs without credentials/query/fragment, a gateway path on the API URL, required values present) and writes `build/staging/`:

| Output        | What it is                                                                 | What you do with it                                                                     |
| ------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `web/`        | Dashboard built for the UI path, with `config.json` set to the API URL     | Copy the folder as-is to the S3 prefix of the UI URL (here `analytics/unified-social/`) |
| `kubernetes/` | Workload with the image, ConfigMap with the environment, Ingress host/path | `kubectl apply -f` the folder (section 3)                                               |

The backend image does not depend on the environment and is built separately (section 2). Frontend, image tag, ConfigMap and Ingress all come from the same `.env`, so they cannot drift: edit the `.env`, rebuild, redeploy.

The ingress replaces the public service prefix `/v1/unified-social` with the application's internal `/v1` prefix. Every externally relevant endpoint—including REST, OAuth callbacks, signed media, and MCP—therefore starts with `/v1` inside the service. The application still knows the selected environment's public service URL so generated links include it.

### Publishing the frontend

Copy `build/staging/web/` to the bucket under the UI path, replacing what is there. Nothing else needs to be uploaded or edited. Keep the bucket private and use CloudFront Origin Access Control. Add a CloudFront behavior for `/analytics/unified-social*` whose origin is the bucket's S3 REST endpoint. Do not use the S3 website endpoint. Never put secrets in `config.json`; every browser can read it.

The app uses hash routing, so routes such as `#/inbox` do not need an origin rewrite. The two entry paths do need to resolve to `index.html`. Associate this CloudFront Function with the behavior's **viewer request** event:

```js
function handler(event) {
  var request = event.request;
  if (request.uri === "/analytics/unified-social" || request.uri === "/analytics/unified-social/") {
    request.uri = "/analytics/unified-social/index.html";
  }
  return request;
}
```

Use no caching for `config.json`, a short cache policy for `index.html`, and a long immutable policy for `/analytics/unified-social/assets/*`. After copying a new build, invalidate the entry document and runtime configuration:

```sh
aws cloudfront create-invalidation \
  --distribution-id REPLACE_WITH_DISTRIBUTION_ID \
  --paths \
    '/analytics/unified-social' \
    '/analytics/unified-social/' \
    '/analytics/unified-social/index.html' \
    '/analytics/unified-social/config.json'
```

## 2. Build the backend image

`deploy/docker/Dockerfile` is backend-only: it does not build or copy the React bundle and listens on the internet-mode port `4781`. Build it from the repository root and tag it with the environment's `UNIFIED_SOCIAL_IMAGE`:

```sh
docker build -f deploy/docker/Dockerfile -t shenuu/unified-social:0.2.4 .
docker push shenuu/unified-social:0.2.4
```

Docker picks up `deploy/docker/Dockerfile.dockerignore` automatically; it keeps `deploy/`, `build/`, docs, tests and local data out of the image. For a multi-architecture image use `docker buildx build --platform linux/amd64,linux/arm64 -f deploy/docker/Dockerfile -t <image> --push .`.

The image runs as a non-root user and persists all installation state under `/data`. A database copy alone is not a complete backup: retain the entire volume because it also contains vault material and media.

## 3. Apply Kubernetes resources

`build/<name>/kubernetes/` holds three files filled from the `.env`: `workload.yaml` (PVC, Deployment with the image tag, Service), `environment.yaml` (ConfigMap) and `ingress.yaml`.

Before applying:

1. Keep staging and production in separate namespaces or clusters so each has an independent ConfigMap, PVC, database, vault and media store.
2. Set `UNIFIED_SOCIAL_TRUSTED_PROXIES` in the `.env` to `127.0.0.1` plus the narrow source CIDR from which the gateway reaches pods. The readiness and liveness probes call the listener from inside the pod with `X-Forwarded-Proto: https`; without `127.0.0.1` (and with `UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP=false`) they get `403 https_required` and the pod never becomes ready.
3. Set the required StorageClass, image pull secret, resource requests/limits, and TLS configuration in `deploy/kubernetes/`.
4. If the ingress is not ingress-nginx, translate the prefix-removal annotations in `deploy/kubernetes/ingress.yaml` to that controller's equivalent.

Apply an environment (replace `staging` with `production` for production):

```sh
kubectl apply -f build/staging/kubernetes/
kubectl rollout status deployment/unified-social
```

A ConfigMap update does not automatically restart an existing pod. After changing only environment URLs, restart the Deployment:

```sh
kubectl rollout restart deployment/unified-social
kubectl rollout status deployment/unified-social
```

The important backend environment values are:

| Variable                            | Source                 | Purpose                                                                 |
| ----------------------------------- | ---------------------- | ----------------------------------------------------------------------- |
| `UNIFIED_SOCIAL_INTERNET_URL`       | `.env` → ConfigMap     | Public API/OAuth/media base, including the gateway prefix               |
| `UNIFIED_SOCIAL_UI_URL`             | `.env` → ConfigMap     | Exact dashboard location; its origin is the only additional CORS origin |
| `UNIFIED_SOCIAL_TRUSTED_PROXIES`    | `.env` → ConfigMap     | Trusts forwarded headers from these addresses (keep `127.0.0.1`)        |
| `UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP` | `.env` → ConfigMap     | Trusts HTTP only after DevNet's API gateway has terminated public HTTPS |
| `UNIFIED_SOCIAL_TRUST_GATEWAY_HOST` | `.env` → ConfigMap     | Accepts the internal Host rewritten by DevNet's API gateway             |
| `UNIFIED_SOCIAL_IMAGE`              | `.env` → Deployment    | Image the pod runs                                                      |
| `UNIFIED_SOCIAL_INTERNET_BIND_HOST` | shared `workload.yaml` | Makes the internet listener reachable through the pod Service           |
| `UNIFIED_SOCIAL_INTERNET_PORT`      | shared `workload.yaml` | Container target port; the cluster Service listens on port `80`         |
| `UNIFIED_SOCIAL_WEB_DIR`            | shared `workload.yaml` | Prevents the API pod from serving a bundled dashboard                   |

Keep one replica. Unified Social uses SQLite and local vault/media state; the example therefore uses `replicas: 1`, `ReadWriteOnce`, and a `Recreate` deployment strategy.

DevNet's API gateway terminates public HTTPS and may rewrite Host to its upstream service name. `UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP=true` allows its HTTP cluster hop, and `UNIFIED_SOCIAL_TRUST_GATEWAY_HOST=true` accepts that rewritten Host. Use both only while the pod port is private to the trusted cluster network. The rewrite is:

```text
/v1/unified-social/health             -> /v1/health
/v1/unified-social/auth/session       -> /v1/auth/session
/v1/unified-social/oauth/x/start      -> /v1/oauth/x/start
/v1/unified-social/oauth/x/callback   -> /v1/oauth/x/callback
/v1/unified-social/m/<signed-link>    -> /v1/m/<signed-link>
/v1/unified-social/mcp                -> /v1/mcp
```

## 4. Register OAuth callback URLs

Update each provider developer app to use the callback URLs shown by Unified Social after deployment. They now include the backend prefix, for example:

```text
https://devnet-testing.cisco.com/v1/unified-social/oauth/x/callback
https://devnet-testing.cisco.com/v1/unified-social/oauth/youtube/callback
```

Use the exact provider-specific path and trailing-slash form shown in the setup page. Some connectors remain loopback-only by provider design.

## 5. Verify the deployment

Verify the ingress and CORS before opening the dashboard:

```sh
curl -i https://devnet-testing.cisco.com/v1/unified-social/health

curl -i -X OPTIONS \
  -H 'Origin: https://testing-developer.cisco.com' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type,x-csrf-token' \
  https://devnet-testing.cisco.com/v1/unified-social/auth/login
```

Expected preflight headers include:

```text
Access-Control-Allow-Origin: https://testing-developer.cisco.com
Access-Control-Allow-Credentials: true
```

Then check:

1. `https://testing-developer.cisco.com/analytics/unified-social/` loads assets without root-path 404s.
2. Sign-in sets the secure session cookie on `devnet-testing.cisco.com`; subsequent API requests succeed.
3. An invite URL points to the CloudFront UI path, not the backend host.
4. An OAuth authorization request uses a callback containing `/v1/unified-social/oauth/...` and returns to the CloudFront UI.
5. The PVC survives a pod restart and scheduled jobs resume.

## Security notes

- CORS allows the exact origin `https://testing-developer.cisco.com`; URL paths are not part of an HTTP Origin.
- Both hosts are HTTPS subdomains of `cisco.com`. The UI uses credentialed fetches so the backend's host-only, secure session cookie is included without exposing it to S3 or CloudFront.
- Do not point the ingress at the local listener (`4777`) or enable LAN HTTP mode. The container uses the hardened internet listener.
- `UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP=true` relaxes the backend-hop HTTPS check, and `UNIFIED_SOCIAL_TRUST_GATEWAY_HOST=true` relaxes Host equality because DevNet rewrites it. Origin, authentication, CSRF, workspace and capability checks remain active.
- Restrict direct access to port `4781` with Kubernetes NetworkPolicy/security controls so only the API gateway/ingress and cluster probes can reach it. Never expose the Service as `NodePort` or `LoadBalancer` while either gateway trust option is enabled.
