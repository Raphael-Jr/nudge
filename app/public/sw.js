/* OpenCode Monitor service worker.
 *
 * Push payload shape (sent by the local bridge):
 *   { title, body, tag, url, level: "critical"|"normal"|"low", sessionID, silent }
 *
 * iOS (WebKit) ignores actions/vibrate/requireInteraction/renotify, but honours
 * title, body, tag, data and the top-level app_badge. Android/Chromium uses the
 * full option set, so the same payload feels "sticky + buzzing" there.
 */

const CACHE = "ocm-shell-v2";
const SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon.svg",
  "/icon-192.png",
  "/fonts/ibm-plex-sans-var.woff2",
  "/fonts/ibm-plex-mono-400.woff2",
  "/fonts/ibm-plex-mono-500.woff2",
  "/fonts/ibm-plex-mono-600.woff2",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL).catch(() => undefined)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const cache = await caches.open(CACHE);
          cache.put("/index.html", fresh.clone());
          return fresh;
        } catch {
          return (await caches.match("/index.html")) || Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req)
          .then((res) => {
            if (res.ok && (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/fonts/"))) {
              const copy = res.clone();
              void caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
          .catch(() => Response.error()),
    ),
  );
});

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "OpenCode Monitor", body: event.data ? event.data.text() : "" };
  }

  const {
    title = "OpenCode Monitor",
    body = "",
    tag,
    url,
    level = "normal",
    sessionID,
    silent = false,
    badge,
  } = payload;

  const critical = level === "critical";

  /** @type {NotificationOptions & { app_badge?: number }} */
  const options = {
    body,
    tag: tag || `ocm-${Date.now()}`,
    data: { url: url || "/?attention=needs", sessionID: sessionID || null },
    silent,
    renotify: critical,
    requireInteraction: critical,
    vibrate: critical ? [450, 180, 450, 180, 450] : [120],
    icon: "/icon-192.png",
    badge: "/badge-96.png",
    app_badge: typeof badge === "number" ? badge : undefined,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const target = data.url || "/?attention=needs";

  event.waitUntil(
    (async () => {
      const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of list) {
        if (new URL(client.url).origin === location.origin) {
          client.postMessage({ type: "attention", sessionID: data.sessionID, url: target });
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "skip-waiting") self.skipWaiting();
});
