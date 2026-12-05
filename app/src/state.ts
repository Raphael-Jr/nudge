/**
 * Derived view state: everything the dashboard renders, computed from the raw
 * session list plus the live attention queues.
 *
 * The important trick: OpenCode already stores `time.idle` and `time.viewed`.
 * "Finished while you were away" is simply `idle > viewed`, no local heuristics.
 */

import {
  isRecentDone,
  isRunning,
  isUnseen,
  projectName,
  type FormInfo,
  type PermissionRequest,
  type SessionInfo,
} from "./api";

export type Needs = "permission" | "form" | null;

export type SessionView = {
  session: SessionInfo;
  project: string;
  running: boolean;
  unseen: boolean;
  recent: boolean;
  needs: Needs;
  permissions: PermissionRequest[];
  forms: FormInfo[];
  subagents: number;
  since: number;
  lastTool?: string;
  lastToolAt?: number;
  accent: "danger" | "warn" | "live" | "done" | "idle";
};

export type Snapshot = {
  views: SessionView[];
  running: number;
  needs: number;
  done: number;
  total: number;
  at: number;
};

export type PendingMap = {
  permissions: Record<string, PermissionRequest[]>;
  forms: Record<string, FormInfo[]>;
};

export type LiveMap = Record<string, { tool?: string; at?: number }>;

export function buildSnapshot(
  sessions: SessionInfo[],
  pending: PendingMap,
  active: Set<string>,
  live: LiveMap,
): Snapshot {
  const roots = sessions.filter((s) => !s.parentID);
  const childrenByParent = new Map<string, number>();
  for (const s of sessions) {
    if (!s.parentID) continue;
    childrenByParent.set(s.parentID, (childrenByParent.get(s.parentID) ?? 0) + 1);
  }

  const views = roots.map((session): SessionView => {
    const permissions = pending.permissions[session.id] ?? [];
    const forms = pending.forms[session.id] ?? [];
    const needs: Needs = permissions.length ? "permission" : forms.length ? "form" : null;
    const running = isRunning(session, active);
    const unseen = !running && isUnseen(session);
    const accent: SessionView["accent"] = needs
      ? needs === "permission"
        ? "danger"
        : "warn"
      : running
        ? "live"
        : unseen
          ? session.outcome === "failed"
            ? "danger"
            : "done"
          : "idle";
    return {
      session,
      project: projectName(session),
      running,
      unseen,
      recent: isRecentDone(session),
      needs,
      permissions,
      forms,
      subagents: childrenByParent.get(session.id) ?? 0,
      since: running ? (session.time.busy ?? session.time.updated) : (session.time.idle ?? session.time.updated),
      lastTool: live[session.id]?.tool,
      lastToolAt: live[session.id]?.at,
      accent,
    };
  });

  const rank = (v: SessionView) =>
    v.needs === "permission" ? 0 : v.needs === "form" ? 1 : v.running ? 2 : v.unseen ? 3 : 4;

  views.sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    if (a.running && b.running) return a.since - b.since;
    return b.session.time.updated - a.session.time.updated;
  });

  return {
    views,
    running: views.filter((v) => v.running && !v.needs).length,
    needs: views.filter((v) => v.needs).length,
    done: views.filter((v) => v.recent && !v.needs).length,
    total: views.length,
    at: Date.now(),
  };
}

/** Apply a live event to the pending queues so the UI reacts before a refetch. */
export function applyEventToPending(
  pending: PendingMap,
  event: { type: string; data?: Record<string, any> },
): PendingMap {
  const d = event.data ?? {};
  const next: PendingMap = {
    permissions: { ...pending.permissions },
    forms: { ...pending.forms },
  };
  const without = (map: Record<string, any[]>, sessionID: string, id: string) => {
    const list = (map[sessionID] ?? []).filter((x) => x.id !== id);
    if (list.length) map[sessionID] = list;
    else delete map[sessionID];
  };

  switch (event.type) {
    case "permission.asked": {
      if (!d.id || !d.sessionID) break;
      const req = d as PermissionRequest;
      const list = next.permissions[req.sessionID] ?? [];
      if (!list.some((p) => p.id === req.id)) next.permissions[req.sessionID] = [...list, req];
      break;
    }
    case "permission.replied":
      if (d.sessionID && d.requestID) without(next.permissions, d.sessionID, d.requestID);
      break;
    case "form.created": {
      const form = d.form as FormInfo | undefined;
      if (!form?.id || !form.sessionID) break;
      const list = next.forms[form.sessionID] ?? [];
      if (!list.some((f) => f.id === form.id)) next.forms[form.sessionID] = [...list, form];
      break;
    }
    case "form.replied":
    case "form.cancelled":
      if (d.sessionID && d.id) without(next.forms, d.sessionID, d.id);
      break;
    case "session.idle":
      // A session that went idle cannot still be blocked on a prompt.
      if (d.sessionID) {
        delete next.permissions[d.sessionID];
        delete next.forms[d.sessionID];
      }
      break;
  }
  return next;
}

/** Which event types the dashboard actually cares about. */
export const WATCHED_EVENTS = [
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  "session.created",
  "session.idle",
  "session.status",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.tool.called",
  "session.renamed",
  "session.deleted",
  "session.metadata.updated",
];
