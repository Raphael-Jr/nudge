# Hosting and sharing

Live instance: **https://usenudge.pages.dev** (Cloudflare Pages project
`usenudge`). The names `nudge` and `nudge-me` were already taken at the global
`*.pages.dev` level, hence `usenudge`.

Two different things are involved, and only one of them can be hosted centrally:

| Piece | Where it runs | Hosted once or per user? |
| --- | --- | --- |
| `app/` — the PWA | Any static host | **Once**, by you. Users just open the URL. |
| `bridge/` — Web Push sender | The machine running OpenCode | **Per user.** It needs the local server and that user's password. |
| OpenCode server | Each user's machine | Per user, already there. |
| Tunnel (`opencode pair --remote`) | Each user's machine | Per user, built into OpenCode. |

The bridge cannot be a shared service without storing every user's OpenCode
password and holding a connection to every user's machine. Keep it local; it
opens no ports and is one `npx` command.

## 1. Host the app once (Cloudflare Pages, free)

Dashboard route:

1. Push the repo to GitHub.
2. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** →
   **Connect to Git**.
3. Build settings:
   - **Root directory:** `app`
   - **Build command:** `npm ci && npm run build`
   - **Build output directory:** `dist`
4. Deploy. You get `https://usenudge.pages.dev`.

CLI route, from the repo root:

```bash
cd app && npm ci && npm run build && cd ..
npx wrangler pages deploy app/dist --project-name usenudge
```

Optional custom domain: Pages → Custom domains. TLS is automatic.

`app/public/_headers` already sets a CSP, `nosniff`, `no-referrer`, immutable
caching for `/assets` and `/fonts`, and `no-cache` for `sw.js`.

### Why Cloudflare Pages and not GitHub Pages

Vite is built with `base: "/"`, so assets and the service worker live at the
origin root. GitHub Pages **project** sites serve under `/<repo>/`, which breaks
those absolute paths. Safe options are Cloudflare Pages, Netlify, Vercel, or a
GitHub Pages **user site** (`<user>.github.io` as the repo name) / custom domain.

Free-tier reality: Pages has unlimited requests and bandwidth, 500 builds/month,
free TLS. This app is a few hundred KB, so hosting costs nothing.

## 2. Publish the bridge (npm, free)

```bash
cd bridge
npm publish --access public
```

The package is set up with `bin`, `files: ["src"]`, and `engines: node >=20`, so
users run:

```bash
npx nudge-bridge
```

The package name `nudge-bridge` is set in `bridge/package.json`; change it if you fork under a scope.

For autostart, point pm2 at the installed binary:

```bash
pm2 start "npx nudge-bridge" --name nudge
pm2 save
```

## 3. What every user does

1. Open your Pages URL on their phone and install the PWA
   (iPhone: Share → Add to Home Screen).
2. On their machine: `opencode pair --remote` and copy the printed URL.
3. In the app: paste the URL and `opencode service get password`.
4. Allow your hosted origin **once**:

   ```bash
   opencode service set cors https://usenudge.pages.dev
   opencode service restart
   ```

   ⚠️ This restarts the OpenCode server and drops running agents. Tell people to
   do it before starting work.

5. Run the bridge: `npx nudge-bridge`.
6. In the app: **Settings → Push to this device → Send test push**.

If a user changes their server password, they re-enter it in the app. If the
tunnel address changes, they paste the new one.

## Optional: no-CORS mode (same-origin front door)

`service set cors` is the only setup step that touches the server, and it
restarts it. The alternative is to serve the app from the machine itself:

```bash
cd app && npm run build && cd ..
node tools/serve.mjs          # serves dist + proxies /api with auth injected
tailscale serve --bg 8787     # https://<machine>.<tailnet>.ts.net
```

The phone opens one origin, so there is no CORS and no password in the browser.
Only tailnet devices can reach it. This is the recommended private setup; the
hosted Pages app is for people who want a public URL.

A per-user Cloudflare Worker proxy would achieve the same, but it sees the
password in transit and must be deployed per user — not shipped by default.

## Costs (free tiers)

| Item | Free? | Limit that matters |
| --- | --- | --- |
| Cloudflare Pages | Yes | 500 builds/month; unlimited requests/bandwidth |
| Cloudflare Workers (optional proxy) | Yes | 100k requests/day, 10 ms CPU |
| npm public package | Yes | — |
| OpenTunnel | Yes | Provided by OpenCode; password-protected |
| Web Push (APNs/FCM/Mozilla) | Yes | No account needed |
| Domain | No | Optional; `*.pages.dev` is free |

## Public-instance checklist

- [x] `LICENSE` (MIT)
- [x] `THIRD_PARTY_NOTICES.md` + `app/public/fonts/OFL.txt`
- [x] CSP and cache headers in `app/public/_headers`
- [ ] README: "Use the hosted app" URL + "Deploy your own"
- [ ] State clearly that this is an unofficial community tool
- [ ] No analytics, no telemetry, no shared backend
- [ ] Never ask for an OpenCode password in a form that leaves the browser —
      the app sends it only to the server the user typed
