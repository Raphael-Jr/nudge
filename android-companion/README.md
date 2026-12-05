# Nudge Alarm (Android companion)

A tiny sideloaded app whose only job is the thing a PWA cannot do: when an
OpenCode session finishes, **light up the screen and cover it** with an alarm,
over the lock screen, until you deal with it.

It is not a second dashboard. The PWA at `https://pc.markhor-piano.ts.net` stays
the place for transcripts, approvals, and prompts. This app only watches for
finishes and rings.

## How it works

- A foreground service polls `GET /api/session?limit=20&order=desc` every 5s
  over Tailscale (the phone must be connected to your tailnet).
- When a root session goes idle with `idle > viewed`, it posts a
  **full-screen-intent** notification (the alarm-clock mechanism) and launches
  `AlarmActivity` over the lock screen with a looping alarm sound and vibration.
- **Open Nudge** deep-links to the PWA alarm screen; **I'm on it** dismisses.

No Firebase, no FCM, no bridge dependency. It reads the same API the PWA does.

## Build

The APK is built in CI — no local Android SDK needed:

1. GitHub → **Actions** → **Android companion** → **Run workflow**.
2. Download the `nudge-alarm-debug` artifact.
3. Install it on the phone (allow install from unknown sources).
4. Open the app:
   - Grant notifications.
   - Tap **Allow full-screen alarms** and enable it in system settings
     (Android 14+ requires this explicitly).
   - Tap **Disable battery optimization** and choose Unrestricted.
   - Server URL is prefilled with `https://pc.markhor-piano.ts.net`.
   - **Start monitoring**.
5. Tap **Test full-screen alarm** to verify the takeover.

## Limitations

- **Android only.** iOS has no equivalent API for third-party apps; Critical
  Alerts need an Apple entitlement and AlarmKit is gated. Keep the PWA there.
- Play Store policy restricts `USE_FULL_SCREEN_INTENT` to alarm/call apps, so
  this is a sideload / internal-testing build.
- The service needs Tailscale connected; if the tunnel is down it keeps retrying.
- It alarms for **finishes**. Permission/form attention still arrives through the
  PWA's Web Push (or you can add the same poll for `/permission` later).
