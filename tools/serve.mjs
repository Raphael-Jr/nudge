#!/usr/bin/env node
/**
 * Same-origin front door for Nudge, meant to sit behind `tailscale serve`.
 *
 *   node tools/serve.mjs          # http://127.0.0.1:8787
 *   tailscale serve --bg 8787     # https://<machine>.<tailnet>.ts.net
 *
 * Why this exists: hosting the PWA on Pages means the API lives on another
 * origin, which needs `opencode service set cors` and a server restart. Serving
 * the built app from the same origin as the API removes CORS entirely, keeps
 * the password on this machine (injected here), and gives the phone one stable
 * HTTPS URL that only tailnet devices can reach.
 */

import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readPassword } from "../bridge/src/discover.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "../app/dist");
const port = Number(process.env.NUDGE_PORT || 8787);
const upstream = new URL(process.env.OPENCODE_URL || "http://127.0.0.1:28894");
const password = readPassword();
const corsOrigin = process.env.NUDGE_CORS_ORIGIN || "https://usenudge.pages.dev";

/** Only the hosted app's origin may read cross-origin responses. */
function corsHeaders(req) {
  const origin = req.headers.origin;
  if (origin !== corsOrigin) return { vary: "origin" };
  const headers = {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-max-age": "86400",
    vary: "origin",
  };
  // Chrome's Private Network Access: a public page (Pages) calling a
  // tailnet/private address needs this on the preflight.
  if (req.headers["access-control-request-private-network"] === "true") {
    headers["access-control-allow-private-network"] = "true";
  }
  return headers;
}

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

if (!existsSync(join(root, "index.html"))) {
  console.error(`No build at ${root}. Run: cd app && npm run build`);
  process.exit(1);
}
if (!password) {
  console.error("No OpenCode password found (~/.config/opencode/service.json).");
  process.exit(1);
}

function proxy(req, res) {
  const target = new URL(req.url, upstream);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers.cookie;
  delete headers.authorization;
  headers.host = upstream.host;
  headers.authorization = "Basic " + Buffer.from(`opencode:${password}`, "utf8").toString("base64");

  const up = http.request(
    {
      protocol: upstream.protocol,
      hostname: upstream.hostname,
      port: upstream.port,
      path: target.pathname + target.search,
      method: req.method,
      headers,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, { ...upRes.headers, ...corsHeaders(req) });
      // SSE and long responses stream straight through.
      upRes.pipe(res);
    },
  );

  up.on("error", (e) => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end(`upstream error: ${e.message}`);
  });
  req.pipe(up);
}

function staticFile(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://nudge").pathname);
  } catch {
    res.writeHead(400).end("bad path");
    return;
  }
  if (pathname === "/") pathname = "/index.html";

  let file = normalize(join(root, pathname));
  if (!file.startsWith(root)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, "index.html");

  const ext = extname(file);
  const cache =
    ext === ".html" || file.endsWith("sw.js") || file.endsWith("manifest.webmanifest")
      ? "no-cache"
      : "public, max-age=3600";
  res.writeHead(200, {
    "content-type": types[ext] || "application/octet-stream",
    "cache-control": cache,
    "x-content-type-options": "nosniff",
  });
  createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://nudge");
  console.log(`${req.method} ${pathname} origin=${req.headers.origin ?? "-"}`);
  if (pathname === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, upstream: upstream.origin }));
    return;
  }
  if (pathname.startsWith("/api/")) {
    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders(req));
      res.end();
      return;
    }
    proxy(req, res);
    return;
  }
  staticFile(req, res);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Nudge front door on http://127.0.0.1:${port}`);
  console.log(`  app:      ${root}`);
  console.log(`  upstream: ${upstream.origin}`);
  console.log(`  expose:   tailscale serve --bg ${port}`);
});
