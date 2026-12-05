# Research — OpenCode mobile monitor

What I verified on this machine (OpenCode **2.3.0**, Windows desktop app) before
choosing the architecture. Everything below is from the live server's
`/openapi.json`, the official docs, or a running experiment.

## 1. How OpenCode V2 is put together

- The desktop app and CLI are clients of a **background service** (`opencode-cli`,
  PID visible in Task Manager). The service owns sessions, plugins, permissions
  and tool execution.
- On Windows it listens on `127.0.0.1:28894`; macOS/Linux/WSL use `49374`.
- Auth is **HTTP Basic**, username always `opencode`, password generated in
  `~/.config/opencode/service.json`. `opencode service set password` changes it.
- `opencode pair` prints a one-time `/auth/connect/{code}` link + QR; it sets a
  30-day session cookie. `opencode pair --remote` exposes the same server over
  **OpenTunnel** (E2E encrypted, password required).
- The server already serves a **SolidJS web UI** at `/` with a web manifest —
  it is installable as a PWA, but it has no push notifications (open feature
  request anomalyco/opencode#58428).

## 2. The API the monitor needs

All verified against the live server.

| Need | Endpoint / field |
| --- | --- |
| Discover server | `GET /api/info` → `{version, urls}` |
| All sessions | `GET /api/session?limit=40&order=desc` |
| Running set | `GET /api/session/active` → `{data: {ses_id: {type:"running"}}}` |
| One session | `GET /api/session/{id}` |
| Pending approvals | `GET /api/session/{id}/permission` |
| Pending questions | `GET /api/session/{id}/form` |
| Answer approval | `POST /api/session/{id}/permission/{req}/reply` `{decision: once\|always\|reject}` |
| Answer question | `POST /api/session/{id}/form/{formId}/reply` `{answer:{key:value}}` |
| Interrupt | `POST /api/session/{id}/interrupt` |
| Mark seen | `POST /api/session/{id}/view` `{idle}` |
| Send prompt | `POST /api/session/{id}/prompt` `{text}` |
| Transcript | `GET /api/session/{id}/message?limit=30&order=desc` |
| Session metadata | `PATCH /api/session/{id}` `{metadata}` |
| Event stream | `GET /api/event?types=...` (SSE) |

### The state model is already there

`Session.Info.time` carries `created`, `updated`, `busy`, `idle`, `viewed`.
Derived without guessing:

- **running** = `busy` exists and (`idle` missing or `busy > idle`)
- **finished unseen** = `idle > viewed`
- **needs you** = a pending permission or form

That last one is the whole product. `viewed` is set by `POST /view`, so "mark
as seen" is a server-side fact, not a local flag.

### Events (SSE)

`GET /api/event?types=...` emits JSON frames (`data: {...}`) plus heartbeats.
The stream is **volatile by contract**: slow consumers are disconnected and
missed events are not replayed, so a consumer must reconcile over REST after
every reconnect. Useful event types:

```
permission.asked   permission.replied
form.created       form.replied        form.cancelled
session.created    session.renamed     session.metadata.updated
session.status     session.idle        session.deleted
session.execution.started|succeeded|failed|interrupted
session.tool.called
```

Payloads worth knowing:

```jsonc
// session.status
{ "sessionID": "ses_…", "status": { "type": "busy" | "idle" | "retry",
  "attempt": 2, "message": "...", "next": 1234,
  "action": { "reason": "rate-limit", "provider": "anthropic", "title": "..." } } }

// permission.asked
{ "id": "per_…", "sessionID": "ses_…", "action": "bash",
  "resources": ["npm test"], "message": "…", "source": { "type": "tool", ... } }

// form.created
{ "form": { "id": "frm_…", "sessionID": "ses_…", "title": "Which tracks?",
  "fields": [ { "key": "tracks", "type": "multiselect", "options": [...] } ] } }
```

`EventSource` cannot send `Authorization`, so both the app and the bridge parse
SSE from `fetch()` streams.

### Forms

A form is the "ask the user a question" primitive (`ctx.session.form.create` in
plugins, `Form.Field` in the API). Field types: `string`, `number`, `integer`,
`boolean`, `multiselect`, `external`. Answers are `{ [key]: value }`; values
are validated server-side (`FormInvalidAnswerError`, `FormAlreadySettledError`).

### Metadata is a usable side channel

`Session.Metadata` is an open object. `PATCH /api/session/{id}` accepts it and
the server emits `session.metadata.updated` with the **full** metadata. This is
how the PWA hands its push subscription to the bridge without a second port:

```
PWA → PATCH monitor session metadata
      { monitor: { devices: { dev_x: { endpoint, keys, vapid, filters } },
                   settings, testAt } }
server → SSE session.metadata.updated
bridge → reads device, sends Web Push
```

I tested the round trip (create → patch → search → read → delete) against 2.3.0.

`/api/experimental/fs/write` also writes arbitrary absolute paths, which would
work as an alternative transport, but it is experimental and more dangerous.

## 3. Push notifications

### Web Push without a cloud

VAPID is just a signed JWT: the sender needs a P-256 keypair, and the browser
push service (FCM/APNs/Mozilla) verifies it against the public key embedded in
the subscription. **No server of yours is required** — the bridge on the
laptop can POST directly to `fcm.googleapis.com` or `web.push.apple.com`.

The PWA generates the keypair (`crypto.subtle` P-256), subscribes with
`applicationServerKey`, and stores the PKCS#8 private key alongside the
subscription. The bridge converts PKCS#8 DER → JWK `d` (web-push wants the raw
base64url scalar).

Verified end-to-end without a phone by stubbing `https.request` under
`web-push`: JWT `Authorization: vapid t=…,k=…`, `aes128gcm` body, `TTL`,
`Urgency` all correct (`bridge/test/push-integration.mjs`).

### Platform matrix (2026)

| Capability | iOS 16.4+ (installed PWA) | Android Chrome | Desktop |
| --- | --- | --- | --- |
| Web Push | ✅ (Home Screen only) | ✅ | ✅ |
| Permission prompt | ✅ from a tap | ✅ | ✅ |
| `title` / `body` / `tag` / `data` | ✅ | ✅ | ✅ |
| `icon` / `badge` / `image` | ❌ ignored | ✅ | ✅ |
| `actions` buttons | ❌ ignored | ✅ | ✅ |
| `vibrate` / `renotify` / `requireInteraction` | ❌ ignored | ✅ | partial |
| `app_badge` (top-level) | ✅ | ✅ | partial |
| Badging API (`setAppBadge`) | ✅ 16.4+ | ✅ | ✅ |
| Background sync / periodic sync | ❌ | partial | ❌ |
| Tap opens app | ✅ `notificationclick` / `navigate` | ✅ | ✅ |

Consequences:

- On iOS, **the payload is the alarm**: no actions, no vibration, no sticky.
  Repeats must come from the sender.
- On Android, `requireInteraction: true` + `vibrate` + actions give a genuinely
  alarm-like notification.
- iOS Focus modes can silence anything short of a Critical Alert. The mitigation
  is to allow the web app in Focus settings; a real Critical Alert needs a
  native app + Apple entitlement, which a hobby monitor will not get.

Declarative Web Push (iOS 18.4+) allows push without a service worker, but it is
strictly less capable than the SW path; not used here.

### Why not the official mobile app?

OpenCode ships iOS/Android apps and the server gained push support in 2.4.3.
At the time of writing (2.3.0 installed here) they don't provide a cross-session
monitor, per-session "always notify", or alarm behaviour, and the server has no
Web Push for paired browsers (#58428). The monitor fills that gap; it can happily
coexist with the official app.

## 4. Existing projects (and the gap)

| Project | What it is | Gap |
| --- | --- | --- |
| `anomalyco/opencode` mobile apps | Official native clients, pairing, push (2.4.3+) | No cross-session monitor/alarm UI; version-gated |
| `omnicus/opencode2-mobile` | Native Expo client, blocked-session inbox, self-hosted encrypted push | Native build; no PWA; no alarm |
| `doza62/opencode-mobile` | Expo app + plugin + `/mobile` QR | Native, Expo push service |
| `barysiuk/opencody-relay` | Push relay for the OpenCody app | Relay service, app-specific |
| `tobrun/opencode-notify` | ~50-line Pushover plugin | One-way, no dashboard, paid app |
| Moshi / Pushary | Commercial agent inboxes | Subscription / third-party cloud |

Nothing combined **a zero-install PWA, a cross-session attention dashboard, and
server-driven repeats** using only the OpenCode API. That is the target.

## 5. Alarm feasibility ladder

1. **Web Push (this project).** Works everywhere. On iOS: banner + sound;
   repeats every 90s; tap → full-screen takeover with looping tone.
2. **Escalation channel (optional, roadmap).** The bridge can additionally POST
   to Pushover (`priority: 2`, repeats until acknowledged, bypasses quiet hours)
   or ntfy (`Priority: 5`) for a genuinely unmissable alert. Both are cheap
   one-way integrations; no new app to build.
3. **Native shell (only if needed).** Capacitor wrapper gives Android
   full-screen intent and custom notification channels; iOS still needs Apple's
   Critical Alerts entitlement, which is granted case by case.

## 6. Risks / things that can bite

- **CORS.** A PWA on another origin needs `opencode service set cors <origin>`
  and a service restart. The dev proxy avoids this locally.
- **Password changes** invalidate the app's stored password (obvious) and
  OpenTunnel pairing links (30-day cookie).
- **Server restarts** can change the port; the bridge re-discovers via the CLI
  on every reconnect.
- **SSE is lossy.** Reconcile after reconnect (implemented).
- **Experimental endpoints** (`/api/experimental/*`) are avoided in the critical
  path.
- **2.3.0 vs 2.4.x.** Push-related server features landed in 2.4.3; this project
  does not depend on them.
- **One plugin instance per location** (if we had used a plugin) would duplicate
  pushes; the standalone bridge sidesteps that entirely.

## Sources

- <https://opencode.ai/docs/cli/web/> — pairing, remote access, service config
- <https://opencode.ai/docs/api/> — API overview
- <https://opencode.ai/docs/build/plugins/server/> — forms, permissions, events,
  storage (read to evaluate a plugin-based design)
- Live `GET /openapi.json` from OpenCode 2.3.0
- <https://github.com/anomalyco/opencode/issues/63992> — push state of the art
- <https://github.com/anomalyco/opencode/issues/58428> — Web Push for browsers
- WebKit/Chrome Web Push documentation on notification option support
