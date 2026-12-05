/**
 * Demo data so the UI can be built and reviewed without a running server.
 * Shapes mirror the real API exactly; times are relative to load.
 */

import type { FormInfo, PermissionRequest, SessionInfo } from "./api";
import type { PendingMap, LiveMap } from "./state";

export type DemoState = {
  sessions: SessionInfo[];
  pending: PendingMap;
  active: string[];
  live: LiveMap;
  startedAt: number;
};

const now = () => Date.now();
const t = (msAgo: number) => now() - msAgo;

function session(
  id: string,
  title: string,
  directory: string,
  keys: Partial<SessionInfo["time"]>,
  extra: Partial<SessionInfo> = {},
): SessionInfo {
  return {
    id,
    projectID: "demo",
    agent: "build",
    model: { id: "claude-sonnet-5-5", providerID: "anthropic" },
    cost: 0.42,
    tokens: { input: 128_000, output: 9_400, reasoning: 3_100, cache: { read: 812_000, write: 0 } },
    time: { created: t(3_600_000), updated: t(30_000), ...keys },
    title,
    location: { directory },
    ...extra,
  };
}

export function demoSeed(): DemoState {
  const sessions: SessionInfo[] = [
    session(
      "ses_demo_perm",
      "Migrate career-ops reports to the new schema",
      "C:\\Users\\haii-intern\\personal\\career-ops",
      { busy: t(9 * 60_000), updated: t(40_000) },
    ),
    session(
      "ses_demo_run",
      "Build the invoice reconciliation script",
      "C:\\Users\\haii-intern\\projects\\finance",
      { busy: t(2 * 60_000 + 12_000), updated: t(8_000) },
    ),
    session(
      "ses_demo_form",
      "Draft the Q2 launch checklist",
      "C:\\Users\\haii-intern\\personal\\content-manager",
      { busy: t(22 * 60_000), idle: t(3 * 60_000), updated: t(3 * 60_000) },
    ),
    session(
      "ses_demo_done",
      "Fix flaky Playwright test in checkout flow",
      "C:\\Users\\haii-intern\\personal\\coup",
      { busy: t(41 * 60_000), idle: t(12 * 60_000), updated: t(12 * 60_000) },
      { outcome: "succeeded" },
    ),
    session(
      "ses_demo_fail",
      "Scrape Greenhouse boards for new grad roles",
      "C:\\Users\\haii-intern\\personal\\job-scraper",
      { busy: t(58 * 60_000), idle: t(35 * 60_000), updated: t(35 * 60_000) },
      { outcome: "failed" },
    ),
    session(
      "ses_demo_seen",
      "Refactor the settings dialog",
      "C:\\Users\\haii-intern\\personal\\read-md",
      { busy: t(90 * 60_000), idle: t(48 * 60_000), viewed: t(45 * 60_000), updated: t(48 * 60_000) },
      { outcome: "succeeded" },
    ),
  ];

  const permission: PermissionRequest = {
    id: "per_demo_1",
    sessionID: "ses_demo_perm",
    action: "bash",
    resources: ["npm run migrate -- --dry-run"],
    save: ["npm run migrate"],
    message: "Wants to run the migration in dry-run mode before touching the tracker.",
  };

  const form: FormInfo = {
    id: "frm_demo_1",
    sessionID: "ses_demo_form",
    title: "Which launch tracks should the checklist cover?",
    fields: [
      {
        key: "tracks",
        type: "multiselect",
        title: "Tracks",
        required: true,
        options: [
          { value: "web", label: "Web app" },
          { value: "ios", label: "iOS" },
          { value: "api", label: "Public API" },
        ],
        default: ["web"],
      },
      {
        key: "note",
        type: "string",
        title: "Anything to call out?",
        placeholder: "Optional context for the agent",
      },
    ],
  };

  return {
    sessions,
    pending: {
      permissions: { [permission.sessionID]: [permission] },
      forms: { [form.sessionID]: [form] },
    },
    active: ["ses_demo_run", "ses_demo_perm"],
    live: {
      ses_demo_run: { tool: "edit", at: t(8_000) },
      ses_demo_perm: { tool: "bash", at: t(40_000) },
    },
    startedAt: now(),
  };
}

/** Advance the running session's clock so the UI feels alive in a demo. */
export function demoStep(state: DemoState): DemoState {
  return {
    ...state,
    sessions: state.sessions.map((s) =>
      state.active.includes(s.id) && s.time.busy
        ? { ...s, time: { ...s.time, updated: now() } }
        : s,
    ),
  };
}
