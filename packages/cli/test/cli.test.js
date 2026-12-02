import { describe, it, expect } from "vitest";
import { parseArgs } from "../src/args.js";

describe("cli args", () => {
  it("defaults to start", () => {
    expect(parseArgs([])).toEqual({ command: "start", flags: {} });
  });
  it("parses flags", () => {
    expect(parseArgs(["start", "--port", "4800", "--no-open", "--verbose"])).toEqual({
      command: "start",
      flags: { port: "4800", open: false, verbose: true },
    });
  });
});
