# Architecture

```
┌──────────────────────┐        HTTPS (OpenTunnel / Tailscale / LAN)
│  Phone PWA           │ ───────────────────────────────────────────┐
│  app/                │                                            │
│  · dashboard         │                                            ▼
│  · actions           │                              ┌───────────────────────────┐
│  · push subscription │                              │  OpenCode V2 server       │
└─────────┬────────────┘                              │  127.0.0.1:28894          │
          │  writes subscription                         │  /api/session, /api/event │
          │  into monitor session metadata               └─────────────┬─────────────┘
          │                                                            │ SSE + REST
          │                                            ┌───────────────▼───────────┐
          └───────────── (not to the bridge) ──────────▶│  Bridge (bridge/)         │
                                                       │  · SSE consumer            │
                                                       │  · rules + dedupe/repeat   │
                                                       │  · Web Push sender         │
                                                       └───────────────┬───────────┘
                                                                       │ VAPID + aes128gcm
                                                                       ▼
                                                        ┌──────────────────────────┐
                                                        │ FCM / APNs / Mozilla     │
                                                        └──────────────┬───────────┘
                                                                       ▼
                                                                  lock screen
```

The bridge never talks to the phone. The phone never talks to the bridge. They
meet through the OpenCode server's session metadata and the browser push
services.

## Components

### `app/` — PWA

- **State**: `useMonitor` polls the session list every 4s, subscribes to
  `/api/event` for immediacy, and seeds pending permissions/forms once per
  connect (bounded concurrency). A dropped SSE stream falls back to polling.
- **Derivation**: `state.ts` turns the raw lists into ranked views
  (`permission` → `question` → `running` → `unseen` → `idle`).
- **Actions**: approve/deny, answer a form, interrupt, mark seen, send a prompt.
- **Push**: `push.ts` generates a P-256 VAPID keypair, subscribes, and merges the
  device into `metadata.monitor.devices` on the `Nudge Device Sync` session.
- **Alarm**: `alarm.ts` + `/?attention=<id>` → full-screen overlay with a
  WebAudio two-tone loop, vibration (Android), wake lock.
- **Service worker**: notification rendering, click routing, app-shell cache.

### `bridge/` — local notifier

- **Discovery**: `OPENCODE_URL` → bundled `opencode-cli api get /api/info` →
  port probes; password from `OPENCODE_PASSWORD` or
  `~/.config/opencode/service.json`.
- **Event loop**: SSE consumer with exponential backoff; `server.connected`
  triggers a full reconcile.
- **Rules**: the table in the README. Pending items carry `sends`/`lastAt` and
  are re-pushed every `repeatSeconds` up to `maxRepeats`, until the matching
  `permission.replied` / `form.replied` / `session.idle` arrives.
- **Delivery**: `web-push` with per-device VAPID keys; 404/410 prunes the device
  from metadata (serialized through a mutex so it cannot clobber a pairing).
- **No inbound listener.** Ever.

## Pairing sequence

```
PWA                         Server                         Bridge
 │  POST /api/session         │                              │
 │  {title:"Nudge Device Sync"}│                              │
 ├───────────────────────────▶│                              │
 │                            │  session.metadata.updated    │
 │                            ├─────────────────────────────▶│
 │  PATCH metadata.monitor.   │                              │  devices map updated
 │  devices[dev_x] = {...}    │                              │
 ├───────────────────────────▶│                              │
 │                            ├─────────────────────────────▶│
 │                            │                              │  (metadata sync every 60s
 │                            │                              │   as a safety net)
```

`testAt` is a timestamp the PWA bumps to ask for a test push; the bridge sees it
in the same event and fires one.

## Why a bridge and not an OpenCode plugin?

A plugin runs in-process and has excellent hooks (`ctx.event.subscribe`,
`ctx.storage`). It was the first design. It was rejected because:

1. Plugins load **once per location**; every instance sees every event, so a
   notifier must dedupe across instances (globalThis claims). The existing
   community workaround for OpenCode push hits exactly this bug.
2. A crash or a bad config edit can take the server down with it.
3. Iterating on a standalone Node process is faster, and it can be supervised
   with pm2/systemd independently of OpenCode.

The trade-off is one more process to keep running. `pm2 save` solves it.

## Why not a cloud relay?

A relay would add: hosting, an account, a credential store, and a party that can
read your session titles. The only thing it buys is "the laptop is off but
notifications still arrive" — which is meaningless, because no agent is running
either. Web Push lets a local process be the sender, so the relay was cut.

If you later want notifications from an always-on remote box, the bridge runs
there unchanged.

## Data model

```ts
MonitorMeta = {
  v: 1,
  devices: {
    [deviceId]: {
      id, name, platform,           // "iPhone" | "Android" | …
      endpoint, keys: { p256dh, auth },
      vapid: { publicKey, privateKey },
      createdAt,
      filters: "all" | "critical" | "finish"
    }
  },
  settings: {
    repeatSeconds: 90,
    maxRepeats: 6,
    quietHours: { enabled, start, end, criticalOnly },
    privacy: boolean
  },
  testAt: number
}
```

Stored in the `Nudge Device Sync` session's metadata, so it follows the server
(and the user's backups) instead of a random file.

## Failure modes

| Failure | Behaviour |
| --- | --- |
| SSE drops | Backoff reconnect + REST reconcile; dashboard keeps polling |
| Server restarts / port moves | Bridge re-discovers on every loop iteration |
| Wrong password | `/api/info` returns 401 → connect screen explains 401 |
| CORS not configured | `TypeError` → connect screen explains the `service set cors` fix |
| No devices paired | Push is skipped (no phantom sends), dashboard still works |
| Device uninstalled | Push service returns 410 → device pruned from metadata |
| Push service throttles | TTL/urgency still set; repeats continue until resolved |
| Duplicate events | Pending map keyed by request/form ID; finish deduped by `idle` |
| Monitoring the monitor | The `Nudge Device Sync` session is empty and never prompted |

## Conventions

- Plain ESM, no build step in `bridge/`.
- The app has exactly one runtime dependency: React.
- All colours/radii live in `:root` in `styles.css`. Fonts are self-hosted in
  `app/public/fonts` (no CDN), so the PWA renders identically offline.
- No gradients, blur, or shadows: colour is reserved for state.
- No `any` in app code except event payloads (`Record<string, any>`), which are
  untyped on the wire.
