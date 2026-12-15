import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": { target: "http://127.0.0.1:8080", xfwd: true, ws: true } } },
  worker: { format: "es" },
  build: { target: "es2023" },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
