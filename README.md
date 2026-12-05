# Nudge

A pocket command center for OpenCode sessions: see how many agents are running,
which ones are blocked on an approval or a question, and get an alarm-style push
when a run finishes while you were away.

**Live app:** <https://usenudge.pages.dev> · **Code:** <https://github.com/Raphael-Jr/nudge>

It is a **PWA** plus a tiny **local bridge**. No cloud account, no relay of ours,
no inbound port. The phone talks to your OpenCode server directly (OpenTunnel,
Tailscale, or your LAN), and the bridge sends Web Push straight to Apple/Google
using keys generated in the browser.

![Dashboard](docs/screenshot-dashboard.png)

![Alarm](docs/screenshot-alarm.png)

## Why this shape

| Requirement | How it is met |
| --- | --- |
| Works from anywhere, not just the LAN | OpenCode V2 already ships `opencode pair --remote` (OpenTunnel): E2E-encrypted HTTPS to your server, password-protected. Tailscale works too. |
| "How many agents are running?" | `GET /api/session/active` + `time.busy` / `time.idle` per session. |
| "Which ones are stuck on a question?" | First-class pending queues: `GET /api/session/{id}/permission` and `/form`. Both can be **answered from the phone**. |
| "Tell me when it finishes" | `time.idle > time.viewed` is literally "finished but unseen". |
| Alarm, not a whisper | Critical pushes are `urgency: high`, sticky, and repeat every 90s until resolved. Tapping opens a full-screen alarm view with a looping tone. |
| No app store, one codebase | Installable PWA (iOS 16.4+, Android, desktop). |

### The honest limitation

A **web** app cannot trigger a true full-screen alarm on iOS (that needs a native
app with the Critical Alerts entitlement). What this does instead:

1. A high-priority push arrives with sound (add the web app to a Focus mode's
   allowed apps so Focus doesn't silence it).
2. The notification **repeats** every 90 seconds while the item is unresolved —
   the alarm is server-driven, so it works even when the app is closed.
3. Tapping it opens a full-screen takeover: signal-orange (or paper-cream when a
   run has finished), giant type, looping tone, vibration on Android, screen
   wake lock.

On Android the notification is also sticky (`requireInteraction`) and vibrates.
If you need a literal klaxon at 3am, see [docs/roadmap.md](docs/roadmap.md) for
the optional Pushover/ntfy escalation tier.

## Repository layout

```
app/        Vite + React PWA (dashboard, actions, push subscription, alarm)
bridge/     Node service on the OpenCode machine (event stream → Web Push)
docs/       research, architecture, roadmap
```

## Design

The interface is an **instrument panel**, not a dashboard template. Flat
surfaces, 1px hairline rules, registration marks at panel corners, numbered
rows, uppercase mono labels, and tabular numerals. Colour is a signal and
nothing else:

- `#b6e36b` lime — working
- `#ffb000` amber — a question is waiting
- `#ff5a36` signal orange — approval needed, or a run failed
- `#ece7db` cream — finished while you were away

No gradients, no blur, no glow, no shadows. Type is self-hosted **IBM Plex
Sans** (titles) and **IBM Plex Mono** (everything measured). The alarm screen is
the one place the palette goes full-bleed — orange for "needs you", cream for
"finished" — so it reads at a glance from across the room.

## Private access with Tailscale (recommended)

The hosted Pages app needs `opencode service set cors` (and a server restart) to
talk to your machine. If you'd rather avoid that — and avoid a public URL — use
the same-origin front door instead. It serves the built app and proxies `/api/*`
with the password injected, so there is no CORS and the phone never stores the
password.

1. Install Tailscale on the PC and the phone, signed into the same tailnet.
2. Build and run the front door:

   ```bash
   cd app && npm run build && cd ..
   node tools/serve.mjs          # http://127.0.0.1:8787
   ```

   Keep it alive: `pm2 start tools/serve.mjs --name nudge-web && pm2 save`.

3. Expose it to the tailnet:

   ```bash
   tailscale serve --bg 8787
   ```

   Tailscale prints `https://<machine>.<tailnet>.ts.net`. If it says HTTPS is
   disabled, enable HTTPS certificates for the tailnet in the admin console.

4. On the phone: open that URL → Add to Home Screen → **Connect with both fields
   empty**. The front door supplies the password.

5. Run the bridge (`npx nudge-bridge`) and enable push in Settings.

Only devices in your tailnet can reach that URL, and push still works because
the origin is HTTPS.

## Hosting and sharing

Nudge is already deployed at **<https://usenudge.pages.dev>** (Cloudflare Pages,
free tier). `nudge` and `nudge-me` were taken, so the project is `usenudge`.

Anyone can use that URL directly — no clone, no build. Each user still runs the
bridge locally, because it needs their machine's OpenCode server and password.
See [docs/deploy.md](docs/deploy.md) for the full walkthrough.

To deploy your own copy:

- Cloudflare Pages: root directory `app`, build `npm ci && npm run build`,
  output `dist`. Free, unlimited bandwidth.
- GitHub Pages project sites break the root-relative asset paths; use a custom
  domain or a `<user>.github.io` repo instead.
- Publish the bridge with `cd bridge && npm publish --access public`, then users
  run `npx nudge-bridge`.
- Each user allows your origin once:
  `opencode service set cors https://usenudge.pages.dev` (this restarts their
  server, so do it before starting agents).

## Quick start

### 1. Run the PWA

```bash
cd app
npm install
npm run dev
```

Open <http://localhost:5173>. The dev server proxies `/api` to
`http://127.0.0.1:28894` and injects the local service password, so you can just
press **Connect** with both fields empty.

Want to see the UI without a server? Open <http://localhost:5173/?demo=1>.

### 2. Run the bridge

```bash
cd bridge
npm install
node src/index.mjs --discover   # sanity check: finds the server + password
node src/index.mjs --status     # what the bridge sees right now
node src/index.mjs              # run it for real
```

Discovery reads `~/.config/opencode/service.json` and asks the bundled
`opencode-cli` for the live URL. Override with `OPENCODE_URL` /
`OPENCODE_PASSWORD`.

### 3. Pair your phone

1. Serve the built app over **HTTPS** (localhost is also a secure context).
2. Open it on the phone and connect with your server URL + password.
3. **iPhone:** Safari → Share → **Add to Home Screen**, then open it from the
   icon. Push only works for the installed web app.
4. In the app: **Settings → Push to this device**.
5. The app creates a session titled `Nudge Device Sync` and stores the push
   subscription in that session's metadata. The bridge reads it from there.
6. **Settings → Send test push**.

The bridge must be running for pushes to arrive.

### 4. Reach the server from anywhere

On the machine running OpenCode:

```bash
opencode pair --remote
```

That prints a one-time, E2E-encrypted HTTPS address for your server. Use it as
the **Server URL** in the app. Pairing links expire in 5 minutes; the address
itself stays valid while remote access is on.

If the app is hosted on a different origin, allow it once:

```bash
opencode service set cors https://your-app.example.com
opencode service restart
```

(Already have Tailscale? Use the machine's tailnet URL instead — no public
exposure at all.)

### 5. Keep the bridge running

```bash
pm2 start bridge/src/index.mjs --name nudge
pm2 save
pm2-startup install   # or pm2-windows-startup on Windows
```

## What the bridge sends

| Event | Push | Repeats |
| --- | --- | --- |
| `permission.asked` | **Approval needed** — action + resource + project | every 90s, up to 6× |
| `form.created` | **Question waiting** — the agent's question | every 90s, up to 6× |
| `session.idle` and `idle > viewed` | **Finished** — project + duration | once |
| `session.execution.failed` | **Run failed** — error + project | once |
| `session.status.type === retry` | **Retrying** — attempt N | max 1 per 10 min |

Deduped by session and event, debounced 6s for finishes, filtered per device
(everything / critical only / finishes only), and quiet-hours aware.

## Security model

- Passwords and push subscriptions live in `localStorage` and in your OpenCode
  database (the monitor session metadata). Nothing is sent to a third party.
- Push payloads are encrypted end-to-end between the bridge and the browser
  (aes128gcm). Apple/Google see ciphertext.
- The bridge opens **no ports**. It only makes outbound requests.
- `opencode pair --remote` exposes the server to the internet behind its
  password — use a long one (`opencode service set password`). Tailscale avoids
  public exposure entirely.
- **Privacy mode** shows counts instead of session titles on the lock screen.

## Commands

```bash
# app
npm run dev          # dev server (proxy + auth injection)
npm run build        # typecheck + static build
npm run preview      # serve the build

# bridge
node src/index.mjs --discover
node src/index.mjs --status
node src/index.mjs --test
node test/push-integration.mjs   # VAPID/JWT/encryption checks, no phone needed
node test/rules-test.mjs         # notification rules with a fake server
```

## Compatibility

Built and verified against **OpenCode 2.3.0** on Windows (desktop app + bundled
`opencode-cli`). The API surface it uses is documented in
[docs/research.md](docs/research.md); the only experimental endpoint in the
critical path is avoided entirely (subscriptions ride on session metadata).

V1 (`1.x`) is out of scope: it has a different API, no forms, and different
permission semantics.
