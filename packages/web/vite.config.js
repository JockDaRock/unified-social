import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Dev: `npm run dev:web` serves the UI on 127.0.0.1:5173 and proxies /v1 to the local service.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    base: env.VITE_BASE_PATH || "/",
    plugins: [react()],
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: { "/v1": "http://127.0.0.1:4777" },
    },
    build: { outDir: "dist", emptyOutDir: true },
  };
});
