# AGENTS.md — nudge

Project context for AI coding agents working in this repo.

## What this is

A PWA + local bridge that monitors OpenCode V2 sessions and sends alarm-style
Web Push notifications. Built for a phone, but works in any browser.

- `app/` — Vite + React + TypeScript PWA. No UI library, hand-written CSS.
- `bridge/` — dependency-light Node ESM service (only `web-push`).
- `tools/serve.mjs` — same-origin front door: serves `app/dist` and proxies
  `/api/*` to the local server with the password injected. Designed for
  `tailscale serve`; removes CORS and keeps the password off the phone.
- `docs/` — research findings, architecture, roadmap. Read `docs/research.md`
  before changing API usage; it lists the exact endpoints and event shapes
  verified against OpenCode 2.3.0.

## Commands

```bash
# app
cd app && npm install
npm run dev            # http://localhost:5173, ?demo=1 for fake data
npm run build          # tsc --noEmit && vite build
npm run typecheck

# bridge
cd bridge && npm install
node src/index.mjs --discover
node src/index.mjs --status
node src/index.mjs --test
node test/push-integration.mjs
node test/rules-test.mjs

# same-origin front door (Tailscale / LAN)
node tools/serve.mjs       # http://127.0.0.1:8787
tailscale serve --bg 8787  # https://<machine>.<tailnet>.ts.net
```

## Invariants (do not break)

1. **No cloud component.** The bridge sends Web Push directly. Do not add a
   relay, an account, or a hosted backend.
2. **No inbound ports.** The bridge is outbound-only. Pairing rides on the
   OpenCode server's session metadata (`session.metadata.updated`).
3. **The phone talks to OpenCode directly.** Never proxy user traffic through a
   third party.
4. **Never mutate user sessions.** The app only:
   - reads sessions/permissions/forms/messages,
   - replies to permissions/forms,
   - sends prompts the user typed,
   - marks sessions viewed,
   - writes the `monitor` key on the `Nudge Device Sync` session's metadata.
5. **PWA must work without push.** The dashboard is useful alone; push is
   additive and must fail soft.
6. **iOS limits are documented, not worked around with hacks.** No claims of a
   true full-screen alarm on iOS.

## Style

- TypeScript strict; no `any` except raw event payloads typed as
  `Record<string, any>`.
- The bridge stays plain `.mjs` with named exports and small classes.
- UI copy is lowercase-leaning, terse, no exclamation marks.
- One signal colour per state: working = `#b6e36b`, question = `#ffb000`,
  approval/failure = `#ff5a36`, finished = `#ece7db`.
- Instrument-panel rules: flat surfaces, 1px hairlines, no gradients, no blur,
  no shadows. Type: IBM Plex Sans (variable) + IBM Plex Mono, self-hosted.
- Numbers are zero-padded and tabular (`02`, not `2`) — it is a counter, not a
  sentence.
- Mobile-first; test at 390×844 before anything else.

## Testing

- `bridge/test/push-integration.mjs` stubs `https.request` under `web-push` and
  asserts VAPID JWT + encryption + headers. No phone needed.
- `bridge/test/rules-test.mjs` drives the rules with a fake server and injected
  clock (finish debounce, repeat cap, filters, dedupe).
- UI: `/?demo=1` is the fixture. Take a 390px screenshot before/after a visual
  change. The last one lives at `docs/screenshot-dashboard.png`.

## Gotchas

- `EventSource` cannot send auth headers — both the app and bridge parse SSE
  from `fetch()` streams.
- `web-push` wants the VAPID private key as a **base64url raw scalar**, not a
  PEM; the PWA stores PKCS#8 DER, so convert via JWK `d` (`bridge/src/push.mjs`).
- `session.tool.called` `data.id` is the call ID, not the tool name.
- The server's SSE contract is lossy on disconnect: always reconcile.
- `opencode service set cors …` restarts the server (kills live sessions). Do it
  when the user is ready, and tell them.
