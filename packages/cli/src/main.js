import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  backupBeforeMigrate,
  dbFile,
  openContext,
  resolveDataDir,
  loadConfig,
} from "@unified-social/core";
import { backupCommand, ownerLoginCommand, verifyDataCommand } from "./admin.js";
import { createJobRunner } from "@unified-social/jobs";
import {
  applyInternetEnv,
  standbyFetch,
  standbyRequested,
  startServer,
} from "@unified-social/server";
import { runStdio, handleStreamableHttp } from "@unified-social/mcp";
import { lanBanner, lanOptions } from "./lan.js";
import { parseArgs } from "./args.js";

const here = path.dirname(fileURLToPath(import.meta.url));
// `npm run build` writes the local dashboard here (repo root build/local/web).
const DEFAULT_WEB_DIR = path.resolve(here, "../../../build/local/web");

const HELP = `Unified Social (local-first)

Usage:
  unified-social start [--port 4777] [--no-open] [--data-dir DIR]   Start the service + web UI
        [--lan] [--lan-port 4780] [--lan-http] [--no-lan]          Network mode (LAN access) for this run; see docs/NETWORK.md
        [--standby]                                                Standby copy: no publishing, jobs, syncs or outbound calls (also UNIFIED_SOCIAL_STANDBY=1)
  unified-social token [--url]                                     Print the local API token (or UI URL)
  unified-social mcp [--workspace 1,2]                             Run the MCP server over stdio (all workspaces, or only these ids)
  unified-social verify-data [--json]                              Counts + checksums of campaigns, posts, campaign links, scheduled posts, media (read-only)
  unified-social backup                                            Consistent SQLite backup next to the database
  unified-social owner-login [--username NAME] [--password-stdin]  Recovery on the PC: set/reset the owner's sign-in password, clear lockouts
        [--unlock-only]                                            (only clear lockouts / re-enable the owner)
  unified-social help

Data dir: UNIFIED_SOCIAL_HOME or the OS default (${resolveDataDir()}).`;

async function start(flags) {
  // Before any migration runs on an existing database, take a consistent backup next to it.
  await backupBeforeMigrate(dbFile(resolveDataDir({ dataDir: flags["data-dir"] })));
  const ctx = openContext({ dataDir: flags["data-dir"] });
  const port = flags.port ? Number(flags.port) : ctx.config.port;
  const standby = standbyRequested({ flags });
  if (standby) {
    // Belt and braces: anything that reaches for the global fetch is refused too.
    globalThis.fetch = standbyFetch({
      onBlocked: (origin) => console.warn(`[standby] blocked outbound call to ${origin}`),
    });
  }
  const internetUrl = applyInternetEnv(ctx.config);
  const webDir = process.env.UNIFIED_SOCIAL_WEB_DIR ?? DEFAULT_WEB_DIR;
  const app = await startServer({
    ctx,
    webDir,
    port,
    logger: { level: flags.verbose ? "info" : "warn" },
    lan: lanOptions(flags),
    mcpHttp: handleStreamableHttp,
    standby,
  });

  // Publishing (X/Instagram at the scheduled time), Meta native-schedule confirmation and the
  // inbox/analytics syncs all run through the persistent job runner. In standby neither the
  // runner nor the sync scheduler starts, so pending jobs stay pending (never claimed).
  const svc = app.svc;
  const { runner, syncTimer } = standby ? {} : startBackgroundWork(ctx, svc);
  const base = `http://127.0.0.1:${port}`;
  const uiUrl = `${base}/#token=${encodeURIComponent(ctx.config.apiToken)}`;
  console.log(`Unified Social is running at ${base}`);
  console.log(`Data dir: ${ctx.dataDir}`);
  console.log(`Health:   ${base}/v1/health`);
  if (standby)
    console.log(
      "STANDBY MODE: job runner and sync scheduler NOT started (no publishing, no syncs, no Bright Data polls); all outbound HTTP calls are blocked.",
    );
  else console.log("Job runner and sync scheduler started.");
  if (internetUrl) {
    const s = svc.internet.status();
    console.log(
      `Internet mode (UNIFIED_SOCIAL_INTERNET_URL): ${internetUrl} -> 127.0.0.1:${s.port} (${s.status}${s.error ? `: ${s.error}` : ""})`,
    );
  }
  for (const line of lanBanner(svc.network.status())) console.log(line);
  if (flags.open !== false) {
    const { default: open } = await import("open");
    await open(uiUrl).catch(() => console.log(`Open this URL in your browser: ${uiUrl}`));
  } else {
    console.log(
      "Browser not opened (--no-open). Run `unified-social token --url` for the UI link.",
    );
  }

  const shutdown = async () => {
    runner?.stop();
    if (syncTimer) clearInterval(syncTimer);
    await app.close();
    ctx.db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

/** Start the job runner and the sync scheduler (not in standby). */
export function startBackgroundWork(ctx, svc) {
  const runner = createJobRunner({
    db: ctx.db,
    getMissedPolicy: () => ctx.config.missedPosts,
    handlers: svc.jobHandlers,
    // Read-only safety net: warns about Scheduled posts that would never publish.
    checks: [
      { name: "scheduled-posts", everyMs: 10 * 60_000, run: (t) => svc.scheduleWatch.run(t) },
    ],
  });
  runner.start();
  const syncTimer = setInterval(() => {
    try {
      svc.scheduler.tick();
    } catch (err) {
      console.error("[sync] scheduling failed:", err.message);
    }
  }, 60_000);
  syncTimer.unref?.();
  setTimeout(() => svc.scheduler.tick(), 5_000).unref?.();
  return { runner, syncTimer };
}

function token(flags) {
  const cfg = loadConfig(resolveDataDir({ dataDir: flags["data-dir"] }));
  console.log(
    flags.url
      ? `http://127.0.0.1:${cfg.port}/#token=${encodeURIComponent(cfg.apiToken)}`
      : cfg.apiToken,
  );
}

/**
 * Agent keys for the MCP server: one per workspace, re-read from config.json on every call so new
 * workspaces and rotated keys work without restarting the MCP client.
 * `--workspace 2,3` limits the server to those workspace ids (the first is the default).
 * @param {string} dataDir
 * @param {string | boolean | undefined} only
 */
export function agentKeysFor(dataDir, only) {
  const ids =
    typeof only === "string" && only.trim() ? only.split(",").map((s) => Number(s.trim())) : null;
  if (ids?.some((n) => !Number.isInteger(n) || n < 1))
    throw new Error("--workspace takes workspace ids, for example --workspace 1,2");
  return () => {
    // Read-only: the running app owns config.json, so the MCP process never writes it.
    const file = path.join(dataDir, "config.json");
    const cfg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    const map = { ...(cfg.workspaceAgentTokens ?? {}) };
    if (cfg.agentToken && !map["1"]) map["1"] = cfg.agentToken; // before the first start on 0.2
    const all = Object.entries(map)
      .map(([id, token]) => ({ workspaceId: Number(id), token }))
      .sort((x, y) => x.workspaceId - y.workspaceId);
    if (!ids) return all;
    return ids.map((id) => all.find((k) => k.workspaceId === id)).filter(Boolean);
  };
}

async function mcp(flags) {
  const dataDir = resolveDataDir({ dataDir: flags["data-dir"] });
  const cfg = loadConfig(dataDir);
  const port = flags.port ? Number(flags.port) : cfg.port;
  // MCP gets agent keys (one per workspace): read + draft only. Approve/schedule/publish stay with
  // the owner (UI).
  await runStdio({
    baseUrl: `http://127.0.0.1:${port}`,
    keys: agentKeysFor(dataDir, flags.workspace),
  });
}

/** @param {string[]} argv */
export async function main(argv) {
  const { command, flags } = parseArgs(argv);
  switch (command) {
    case "start":
      return start(flags);
    case "token":
      return token(flags);
    case "mcp":
      return mcp(flags);
    case "verify-data":
      return verifyDataCommand(flags);
    case "backup":
      return backupCommand(flags);
    case "owner-login":
      return ownerLoginCommand(flags);
    case "help":
    case "--help":
    case "-h":
      console.log(HELP);
      return;
    default:
      console.error(`Unknown command: ${command}\n\n${HELP}`);
      process.exitCode = 1;
  }
}
