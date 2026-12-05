# Roadmap

## M0 — usable now (this repo)

- [x] PWA dashboard: running / needs-you / finished, live via SSE + polling
- [x] Per-session detail: transcript tail, tokens, cost, model, subagents
- [x] Remote actions: approve/deny, answer forms, interrupt, prompt, mark seen
- [x] Pairing without a second service (session metadata)
- [x] Bridge: discovery, SSE, rules, dedupe, repeats, quiet hours, privacy
- [x] Web Push with per-device VAPID, verified sender (`bridge/test/*`)
- [x] Full-screen alarm view with looping tone + wake lock
- [x] Demo mode (`/?demo=1`) and a screenshot in the README

## M1 — harden the daily loop

- [ ] On-device verification on iOS 18/26 and Android 15; document Focus setup
- [ ] Notification "acknowledge" action that resolves the pending item from the
      notification itself (Android actions; iOS opens the app)
- [ ] Badge count on the home-screen icon (`setAppBadge` from the page + `app_badge`
      in the push payload)
- [ ] Offline shell: show the last snapshot with a "stale" banner
- [ ] Push subscription rotation (iOS can drop subscriptions after long inactivity;
      re-subscribe on launch if `getSubscription()` is null)
- [ ] Snooze that actually schedules a re-push (currently in-app only)
- [ ] Settings: per-project mute, "only notify when I'm away" heuristic
- [ ] Bridge: Windows service recipe tested end-to-end (pm2 + startup)

## M2 — escalation and context

- [ ] Optional Pushover / ntfy channel for emergencies (priority 2 / 5,
      repeat-until-acknowledged, bypasses Focus/quiet hours)
- [ ] Rich notification body: last assistant sentence instead of just the project
      (fetch one message on finish; cache)
- [ ] Smart grouping: one notification per project instead of per session when a
      batch runs
- [ ] "Doom-scroll guard": if a session has been unseen for > N minutes, escalate
      the repeat interval
- [ ] Timeline view: what finished today, grouped by project

## M3 — if the PWA ceiling hurts

- [ ] Capacitor shell for Android: full-screen intent, custom alarm channel,
      notification actions with real background handling
- [ ] iOS: investigate Critical Alerts entitlement; otherwise keep the
      repeat-based alarm and document it honestly
- [ ] Deep links into the OpenCode web UI session route (once its router is
      stable) instead of opening the app root
- [ ] Upstream: if OpenCode adds Web Push for paired browsers (#58428) or an
      official "attention" event, prefer it over the bridge's polling fallback

## Known gaps

- iOS cannot vibrate or show notification action buttons from the web.
- `session.tool.called` does not reliably carry the tool name; the dashboard
  reads the transcript tail every 15s instead.
- `GET /api/session?limit=40` is a page, not a total; the footer count is
  "sessions considered", not "all sessions ever".
- The bridge trusts the monitor session's metadata completely. Anyone with the
  server password can register a device — which is the same trust boundary as
  the rest of the API.
