import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Dev proxy: the phone talks to the OpenCode server directly, but during local
 * development we proxy `/api` so the browser sees one origin and we never need
 * CORS. The proxy injects Basic auth from the local service password.
 */
function servicePassword(): string {
  if (process.env.OPENCODE_PASSWORD) return process.env.OPENCODE_PASSWORD;
  try {
    const raw = readFileSync(join(homedir(), ".config", "opencode", "service.json"), "utf8");
    return JSON.parse(raw).password ?? "";
  } catch {
    return "";
  }
}

const target = process.env.OPENCODE_URL || "http://127.0.0.1:28894";
const auth =
  "Basic " + Buffer.from(`opencode:${servicePassword()}`, "utf8").toString("base64");

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/api": {
        target,
        changeOrigin: true,
        headers: { authorization: auth },
      },
    },
  },
  build: { outDir: "dist", sourcemap: false },
});
