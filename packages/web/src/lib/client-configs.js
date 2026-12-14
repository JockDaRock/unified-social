// Copy-paste MCP client configs for network mode (docs/NETWORK.md has the same, with which parts
// were tested). Placeholders stay in angle brackets until the owner reveals a key.

export const MCP_REMOTE_VERSION = "0.15.2";
export const MAC_CA_PATH = "/Users/<you>/.unified-social/unified-social-local-ca.pem";

const slug = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "workspace";

/**
 * @param {{ baseUrl: string, workspaceName?: string, key?: string|null, caPath?: string }} o
 *   baseUrl like https://192.168.1.40:4780 (no trailing slash)
 */
export function clientConfigs({ baseUrl, workspaceName, key, caPath = MAC_CA_PATH }) {
  const url = `${baseUrl}/v1/mcp`;
  const http = baseUrl.startsWith("http:");
  const k = key || "<AGENT_KEY>";
  const name = `unified-social-${slug(workspaceName)}`;
  const caLine = http
    ? ""
    : `export NODE_EXTRA_CA_CERTS="$HOME/.unified-social/unified-social-local-ca.pem"\n`;
  const remote = {
    command: "npx",
    args: [
      "-y",
      `mcp-remote@${MCP_REMOTE_VERSION}`,
      url,
      "--header",
      "Authorization:${AUTH_HEADER}",
      ...(http ? ["--allow-http"] : []),
    ],
    env: { AUTH_HEADER: `Bearer ${k}`, ...(http ? {} : { NODE_EXTRA_CA_CERTS: caPath }) },
  };
  const json = (o) => JSON.stringify(o, null, 2);
  return {
    name,
    url,
    caDownload: http
      ? null
      : `mkdir -p ~/.unified-social && curl -fsSk ${baseUrl}/v1/network/cert.pem -o ~/.unified-social/unified-social-local-ca.pem\nopenssl x509 -in ~/.unified-social/unified-social-local-ca.pem -noout -fingerprint -sha256`,
    claudeCode: `${caLine}claude mcp add --transport http ${name} ${url} \\\n  --header "Authorization: Bearer ${k}"`,
    claudeDesktop: json({ mcpServers: { [name]: remote } }),
    cursorRemote: json({ mcpServers: { [name]: remote } }),
    cursorUrl: json({ mcpServers: { [name]: { url, headers: { Authorization: `Bearer ${k}` } } } }),
  };
}
