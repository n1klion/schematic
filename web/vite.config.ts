import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    proxy: {
      "/api": { target: "http://127.0.0.1:8080", xfwd: true, ws: true },
      // Docs for agents are served by the API server outside /api.
      "^/(llms\\.txt|llms-full\\.txt|docs/.+\\.md|spec/.+\\.md)$": { target: "http://127.0.0.1:8080" },
    },
  },
  worker: { format: "es" },
  build: { target: "es2023" },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
