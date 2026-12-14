import { describe, it, expect } from "vitest";
import {
  fillTemplate,
  kubernetesVars,
  parseEnv,
  planBuild,
  singleHostEnvFile,
} from "../../../scripts/deploy-config.js";

const K8S = {
  UNIFIED_SOCIAL_TARGET: "kubernetes",
  UNIFIED_SOCIAL_INTERNET_URL: "https://api.example.com/v1/unified-social/",
  UNIFIED_SOCIAL_UI_URL: "https://ui.example.com/analytics/unified-social/",
  UNIFIED_SOCIAL_TRUSTED_PROXIES: "10.0.0.0/8",
  UNIFIED_SOCIAL_IMAGE: "registry.example.com/unified-social:1.0.0",
  UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP: "true",
};

describe("environment build plan", () => {
  it("parses KEY=value files, ignoring comments and blank lines", () => {
    expect(parseEnv("# c\n\nA=1\nB = x=y\n")).toEqual({ A: "1", B: "x=y" });
  });

  it("local needs no URLs and builds for the site root", () => {
    expect(planBuild({ UNIFIED_SOCIAL_TARGET: "local" })).toEqual({
      target: "local",
      basePath: "/",
    });
  });

  it("kubernetes derives the frontend path, API URL and template values", () => {
    const plan = planBuild(K8S);
    expect(plan).toMatchObject({
      basePath: "/analytics/unified-social/",
      internetUrl: "https://api.example.com/v1/unified-social",
      uiUrl: "https://ui.example.com/analytics/unified-social",
    });
    const vars = kubernetesVars(plan);
    expect(vars).toMatchObject({
      API_HOST: "api.example.com",
      API_PATH_REGEX: "/v1/unified-social",
      UNIFIED_SOCIAL_IMAGE: "registry.example.com/unified-social:1.0.0",
      UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP: "true",
      UNIFIED_SOCIAL_TRUST_GATEWAY_HOST: "false",
    });
    expect(fillTemplate("- host: ${API_HOST}\n  path: ${API_PATH_REGEX}(.*)", vars)).toBe(
      "- host: api.example.com\n  path: /v1/unified-social(.*)",
    );
    expect(() => fillTemplate("${UNKNOWN}", vars)).toThrow(/No value/);
  });

  it("single-host serves the dashboard itself and writes a systemd environment file", () => {
    const plan = planBuild({
      UNIFIED_SOCIAL_TARGET: "single-host",
      UNIFIED_SOCIAL_INTERNET_URL: "https://social.example.com",
    });
    expect(plan.basePath).toBe("/");
    const text = singleHostEnvFile(plan, "/srv/app/build/prod/web");
    expect(text).toContain("UNIFIED_SOCIAL_INTERNET_URL=https://social.example.com\n");
    expect(text).toContain("UNIFIED_SOCIAL_TRUSTED_PROXIES=127.0.0.1,::1\n");
    expect(text).toContain("UNIFIED_SOCIAL_WEB_DIR=/srv/app/build/prod/web\n");
    expect(text).not.toContain("TRUST_GATEWAY");
    expect(() => planBuild({ ...K8S, UNIFIED_SOCIAL_TARGET: "single-host" })).toThrow(
      /UI_URL is for kubernetes/,
    );
  });

  it("rejects bad targets, http, credentials, missing gateway path and missing values", () => {
    expect(() => planBuild({})).toThrow(/UNIFIED_SOCIAL_TARGET/);
    expect(() =>
      planBuild({ ...K8S, UNIFIED_SOCIAL_INTERNET_URL: "http://api.example.com/v1/x" }),
    ).toThrow(/https/);
    expect(() =>
      planBuild({ ...K8S, UNIFIED_SOCIAL_UI_URL: "https://u:p@ui.example.com/a" }),
    ).toThrow(/credentials/);
    expect(() =>
      planBuild({ ...K8S, UNIFIED_SOCIAL_INTERNET_URL: "https://api.example.com" }),
    ).toThrow(/gateway path/);
    expect(() => planBuild({ ...K8S, UNIFIED_SOCIAL_TRUSTED_PROXIES: "" })).toThrow(
      /TRUSTED_PROXIES/,
    );
    expect(() => planBuild({ ...K8S, UNIFIED_SOCIAL_IMAGE: "" })).toThrow(/IMAGE/);
    expect(() => planBuild({ ...K8S, UNIFIED_SOCIAL_TRUST_GATEWAY_HOST: "yes" })).toThrow(
      /true or false/,
    );
  });
});
