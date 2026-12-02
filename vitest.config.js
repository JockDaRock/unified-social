import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.{js,jsx}"],
    environment: "node",
  },
});
