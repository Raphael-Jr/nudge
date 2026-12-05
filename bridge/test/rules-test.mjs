/**
 * Rule-engine test with a fake server and a capturing pusher.
 *   node test/rules-test.mjs
 */

import { Rules } from "../src/rules.mjs";

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

const clock = { t: 1_800_000_000_000 };
const now = () => clock.t;

const sessions = {
  ses_1: {
    id: "ses_1",
    title: "Migrate reports",
    location: { directory: "C:\\work\\career-ops" },
    time: { created: clock.t, updated: clock.t, busy: clock.t - 60_000, idle: clock.t - 60_000 },
  },
  ses_2: {
    id: "ses_2",
    title: "Fix flaky test",
    location: { directory: "C:\\work\\coup" },
    time: { created: clock.t, updated: clock.t, busy: clock.t - 300_000, idle: clock.t, viewed: 0 },
  },
};

const pushes = [];
const devices = {
  dev_phone: {
    id: "dev_phone",
    name: "Phone",
    endpoint: "https://example.test/x",
    keys: { p256dh: "x", auth: "y" },
    vapid: { publicKey: "x", privateKey: "y" },
    filters: "all",
  },
};

const api = {
  monitorSession: async () => ({
    id: "ses_monitor",
    metadata: {
      monitor: {
        devices,
        settings: { repeatSeconds: 60, maxRepeats: 1, quietHours: { enabled: false } },
      },
    },
  }),
  session: async (id) => sessions[id],
  sessions: async () => Object.values(sessions),
  pending: async () => ({ permissions: [], forms: [] }),
  updateMetadata: async () => undefined,
};

const pusher = {
  send: async (targets, payload) => {
    pushes.push({ targets: targets.map((d) => d.id), payload });
    return targets.map((d) => ({ device: d.id, ok: true }));
  },
};

const rules = new Rules({ api, pusher, now, options: { finishDelayMs: 5 } });
await rules.bootstrap();
check("bootstrap loads devices", rules.devices.size === 1);

/* 1. permission → immediate critical push, deduped */
const permissionEvent = {
  type: "permission.asked",
  data: {
    id: "per_1",
    sessionID: "ses_1",
    action: "bash",
    resources: ["npm test"],
    message: "Run the suite",
  },
};
await rules.onEvent(permissionEvent);
check("permission push sent", pushes.length === 1, String(pushes.length));
check("critical level", pushes[0]?.payload.level === "critical");
check("deep link points at session", pushes[0]?.payload.url === "/?attention=ses_1");
check("body names the command", String(pushes[0]?.payload.body).includes("bash: npm test"));

await rules.onEvent(permissionEvent);
check("duplicate event does not double-push", pushes.length === 1);

/* 2. repeats until resolved */
clock.t += 61_000;
await rules.tick();
check("repeat after repeatSeconds", pushes.length === 2, String(pushes.length));
check("repeat says still waiting", String(pushes[1]?.payload.title).includes("Still waiting"));
clock.t += 61_000;
await rules.tick();
check("stops at maxRepeats", pushes.length === 2, String(pushes.length));

await rules.onEvent({ type: "permission.replied", data: { sessionID: "ses_1", requestID: "per_1" } });
check("reply clears pending", rules.pending.size === 0);

/* 3. idle → finish push after debounce, unless viewed */
await rules.onEvent({ type: "session.idle", data: { sessionID: "ses_2" } });
await new Promise((r) => setTimeout(r, 40));
const finish = pushes.find((p) => p.payload.kind === "finish");
check("finish push sent", !!finish, JSON.stringify(pushes.map((p) => p.payload.kind)));
check("finish is normal priority", finish?.payload.level === "normal");
check("finish names the project", String(finish?.payload.body).includes("coup"));

const before = pushes.length;
sessions.ses_2.time.viewed = sessions.ses_2.time.idle = clock.t;
await rules.onEvent({ type: "session.idle", data: { sessionID: "ses_2" } });
await new Promise((r) => setTimeout(r, 40));
check("viewed session does not push", pushes.length === before, `${pushes.length - before} extra`);

/* 4. device filters */
rules.devices.get("dev_phone").filters = "finish";
const beforeFilter = pushes.length;
await rules.onEvent({
  type: "permission.asked",
  data: { id: "per_2", sessionID: "ses_1", action: "edit", resources: ["a.ts"] },
});
check(
  "finish-only device skips approvals",
  pushes.slice(beforeFilter).every((p) => p.payload.kind !== "permission"),
  JSON.stringify(pushes.slice(beforeFilter).map((p) => p.payload.kind)),
);

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}\n`);
process.exit(failures === 0 ? 0 : 1);
