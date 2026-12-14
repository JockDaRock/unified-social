import { describe, it, expect } from "vitest";
import { parseArgs } from "../src/args.js";
import { lanBanner, lanOptions } from "../src/lan.js";

const opts = (...argv) => lanOptions(parseArgs(["start", ...argv]).flags);

describe("start --lan", () => {
  it("is off unless asked; --lan turns it on for this run", () => {
    expect(opts()).toBeNull();
    expect(opts("--no-open")).toBeNull();
    expect(opts("--lan")).toEqual({ enabled: true });
    expect(opts("--lan", "--no-open")).toEqual({ enabled: true });
    expect(opts("--no-lan")).toEqual({ enabled: false });
  });
  it("takes a port and the plain-HTTP opt-in", () => {
    expect(opts("--lan", "--lan-port", "4790")).toEqual({ enabled: true, port: 4790 });
    expect(opts("--lan", "4791")).toEqual({ enabled: true, port: 4791 });
    expect(opts("--lan", "--lan-http")).toEqual({ enabled: true, plainHttp: true });
    expect(opts("--lan-port", "4792")).toEqual({ enabled: true, port: 4792 });
    expect(() => opts("--lan", "--lan-port", "80")).toThrow(/1024 to 65535/);
  });
  it("prints the LAN URLs, MCP URL, fingerprint and firewall note", () => {
    const base = {
      enabled: true,
      source: "flag",
      status: "listening",
      port: 4780,
      plainHttp: false,
      urls: ["https://192.168.1.40:4780", "https://my-pc.local:4780"],
      mcpUrls: ["https://192.168.1.40:4780/v1/mcp"],
      cert: { caFingerprint: "AB:CD" },
    };
    const text = lanBanner(base).join("\n");
    expect(text).toMatch(/https:\/\/192\.168\.1\.40:4780\//);
    expect(text).toMatch(/my-pc\.local/);
    expect(text).toMatch(/MCP over HTTP: https:\/\/192\.168\.1\.40:4780\/v1\/mcp/);
    expect(text).toMatch(/AB:CD/);
    expect(text).toMatch(/Windows will ask to allow Node\.js.*Private networks only/);
    expect(lanBanner({ ...base, plainHttp: true, cert: null }).join("\n")).toMatch(
      /WARNING: plain HTTP/,
    );
    expect(
      lanBanner({ ...base, status: "failed", error: "Port 4780 is already in use." }).join("\n"),
    ).toMatch(/FAILED/);
    expect(lanBanner({ enabled: false })).toEqual([]);
  });
});
