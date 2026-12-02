import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { openContext } from "@unified-social/core";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/unified-social.js");

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** Start the real CLI on a temp data dir with a job that is already due; return its state later. */
async function runWithDueJob(env) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "us-standby-cli-"));
  const ctx = openContext({ dataDir });
  ctx.db
    .prepare("INSERT INTO jobs (type, payload, run_at) VALUES ('standby_probe', '{}', ?)")
    .run(new Date(Date.now() - 1000).toISOString());
  ctx.db.close();
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [bin, "start", "--no-open", "--no-lan", "--port", String(port), "--data-dir", dataDir],
    { env: { ...process.env, ...env, UNIFIED_SOCIAL_WEB_DIR: dataDir }, stdio: "pipe" },
  );
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  await new Promise((r) => setTimeout(r, 8000)); // runner ticks every 5 s
  const health = await fetch(`http://127.0.0.1:${port}/v1/health`).then((r) => r.json());
  child.kill("SIGTERM");
  await new Promise((r) => child.once("exit", r));
  const after = openContext({ dataDir });
  const job = after.db
    .prepare("SELECT state, attempts FROM jobs WHERE type = 'standby_probe'")
    .get();
  after.db.close();
  return { out, health, job };
}

describe("start --standby (real process)", () => {
  it("never claims a due job and says so", async () => {
    const { out, health, job } = await runWithDueJob({ UNIFIED_SOCIAL_STANDBY: "1" });
    expect(out).toContain("STANDBY MODE");
    expect(health.standby).toBe(true);
    expect(job).toEqual({ state: "queued", attempts: 0 });
  }, 20_000);

  it("without standby the same job is picked up (control)", async () => {
    const { out, health, job } = await runWithDueJob({ UNIFIED_SOCIAL_STANDBY: "" });
    expect(out).toContain("Job runner and sync scheduler started");
    expect(health.standby).toBe(false);
    expect(job.state).not.toBe("queued");
  }, 20_000);
});
