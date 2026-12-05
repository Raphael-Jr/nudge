/**
 * Notification rules.
 *
 * OpenCode already models the three states that matter:
 *   - pending permission request  → blocked on approval
 *   - pending form                → blocked on a question
 *   - time.idle > time.viewed     → finished while you were away
 *
 * The bridge turns those into pushes, dedupes them, and keeps re-pinging
 * unresolved critical items (the "alarm" behaviour) until something resolves.
 */

const DEFAULT_SETTINGS = {
  repeatSeconds: 90,
  maxRepeats: 6,
  quietHours: { enabled: false, start: "23:00", end: "08:00", criticalOnly: true },
  privacy: false,
  finishWhenViewed: false,
  finishAlarm: true,
  finishRepeatSeconds: 30,
  finishMaxRepeats: 8,
};

const DEFAULTS = {
  finishDelayMs: 6_000,
  retryCooldownMs: 10 * 60_000,
  staleMs: 2 * 3600_000,
};

export class Rules {
  constructor({ api, pusher, log = () => {}, now = () => Date.now(), options = {} }) {
    this.api = api;
    this.pusher = pusher;
    this.log = log;
    this.now = now;
    this.options = { ...DEFAULTS, ...options };

    this.devices = new Map();
    this.acks = {};
    this.settings = structuredClone(DEFAULT_SETTINGS);
    this.pending = new Map(); // key → item
    this.finishAlarms = new Map(); // key → { sessionID, idle, sends, lastAt }
    this.sent = new Map(); // dedupe key → timestamp
    this.sessions = new Map(); // id → SessionInfo
    this.seenTestAt = 0;
    this.finishTimers = new Map();
    this.monitorSessionID = undefined;
    this.metadataMutex = Promise.resolve();
  }

  /* ---------------------------------------------------------------- */
  /* Metadata                                                          */
  /* ---------------------------------------------------------------- */

  async bootstrap() {
    const session = await this.api.monitorSession();
    if (!session) {
      this.log("no monitor session yet — waiting for a device to pair");
      return;
    }
    this.monitorSessionID = session.id;
    this.applyMetadata(session.metadata?.monitor);
    this.log(
      `paired devices: ${[...this.devices.values()].map((d) => d.name).join(", ") || "none"}`,
    );
  }

  applyMetadata(meta) {
    if (!meta || typeof meta !== "object") return;
    if (meta.settings) {
      this.settings = {
        ...DEFAULT_SETTINGS,
        ...meta.settings,
        quietHours: { ...DEFAULT_SETTINGS.quietHours, ...(meta.settings.quietHours ?? {}) },
      };
    }
    if (meta.devices) {
      const next = new Map();
      for (const [id, device] of Object.entries(meta.devices)) {
        if (device?.endpoint && device?.keys && device?.vapid) next.set(id, { ...device, id });
      }
      this.devices = next;
    }
    if (meta.acks) this.acks = meta.acks;
    if (typeof meta.testAt === "number" && meta.testAt > this.seenTestAt) {
      this.seenTestAt = meta.testAt;
      // Only honor a fresh request; do not replay an old test on every restart.
      if (this.now() - meta.testAt < 60_000) void this.sendTest();
    }
  }

  async syncMetadata() {
    if (!this.monitorSessionID) {
      await this.bootstrap();
      return;
    }
    try {
      const session = await this.api.session(this.monitorSessionID);
      this.applyMetadata(session.metadata?.monitor);
    } catch {
      /* server may be restarting */
    }
  }

  /** Remove devices the push service rejected (410/404), without racing other writers. */
  async pruneDead(ids) {
    if (!ids.length || !this.monitorSessionID) return;
    this.metadataMutex = this.metadataMutex.then(async () => {
      try {
        const session = await this.api.session(this.monitorSessionID);
        const meta = structuredClone(session.metadata?.monitor ?? { v: 1 });
        if (!meta.devices) return;
        for (const id of ids) delete meta.devices[id];
        await this.api.updateMetadata(this.monitorSessionID, {
          ...(session.metadata ?? {}),
          monitor: meta,
        });
        this.log(`pruned ${ids.length} dead device(s)`);
      } catch (e) {
        this.log(`could not prune devices: ${e.message}`);
      }
    });
    await this.metadataMutex;
  }

  /* ---------------------------------------------------------------- */
  /* Session cache                                                     */
  /* ---------------------------------------------------------------- */

  async session(id) {
    const cached = this.sessions.get(id);
    if (cached) return cached;
    try {
      const s = await this.api.session(id);
      this.sessions.set(id, s);
      return s;
    } catch {
      return undefined;
    }
  }

  remember(session) {
    if (session?.id) this.sessions.set(session.id, session);
  }

  title(session) {
    return session?.title || "Untitled session";
  }

  project(session) {
    const dir = session?.location?.directory ?? "";
    return dir.split(/[\\/]/).filter(Boolean).pop() || dir || "OpenCode";
  }

  async rootTitle(session) {
    if (!session) return "A session";
    if (!session.parentID) return this.title(session);
    const parent = await this.session(session.parentID);
    return parent ? `${this.title(parent)} (subagent)` : this.title(session);
  }

  /* ---------------------------------------------------------------- */
  /* Events                                                            */
  /* ---------------------------------------------------------------- */

  async onEvent(event) {
    const d = event.data ?? {};
    switch (event.type) {
      case "permission.asked":
        await this.addPending({
          key: `perm:${d.id}`,
          kind: "permission",
          id: d.id,
          sessionID: d.sessionID,
          line: describePermission(d),
          message: d.message,
          level: "critical",
        });
        break;

      case "permission.replied":
        this.pending.delete(`perm:${d.requestID}`);
        break;

      case "form.created": {
        const form = d.form ?? {};
        await this.addPending({
          key: `form:${form.id}`,
          kind: "form",
          id: form.id,
          sessionID: form.sessionID,
          line: form.title ?? "The agent asked a question",
          level: "critical",
        });
        break;
      }

      case "form.replied":
      case "form.cancelled":
        this.pending.delete(`form:${d.id}`);
        break;

      case "session.created":
        if (d.sessionID) {
          this.remember({
            id: d.sessionID,
            parentID: d.parentID,
            title: d.title,
            projectID: d.projectID,
            location: d.location,
            metadata: d.metadata,
            time: { created: event.created ?? this.now(), updated: event.created ?? this.now() },
          });
        }
        break;

      case "session.renamed":
        if (d.sessionID && d.title) {
          const s = this.sessions.get(d.sessionID);
          if (s) s.title = d.title;
        }
        break;

      case "session.metadata.updated":
        if (d.metadata?.monitor) {
          // Adopt the monitor session on first sight, even if it was created
          // after the bridge started (the common case: pair the phone later).
          if (!this.monitorSessionID && (d.metadata.monitor.devices || d.metadata.monitor.vapid)) {
            this.monitorSessionID = d.sessionID;
            this.log(`adopted monitor session ${d.sessionID}`);
          }
          if (d.sessionID === this.monitorSessionID) this.applyMetadata(d.metadata.monitor);
        }
        break;

      case "session.status":
        if (d.status?.type === "retry") await this.onRetry(d.sessionID, d.status);
        else if (d.status?.type === "idle") await this.onIdle(d.sessionID);
        break;

      case "session.idle":
        await this.onIdle(d.sessionID);
        break;

      case "session.execution.failed":
        await this.onFailure(d.sessionID, d.error, event.id);
        break;

      case "session.execution.interrupted":
        this.clearPermissionPending(d.sessionID);
        break;

      case "session.execution.succeeded":
        // A completed run makes the corresponding idle notification redundant;
        // idle still decides "unseen", so nothing to push here.
        this.clearPermissionPending(d.sessionID);
        break;

      case "session.deleted":
        this.sessions.delete(d.sessionID);
        this.clearPermissionPending(d.sessionID);
        break;
    }
  }

  async addPending(item) {
    if (!item.sessionID || this.pending.has(item.key)) return;

    // Claim the key synchronously so concurrent reconcile passes cannot double-push.
    const record = {
      ...item,
      sessionTitle: "A session",
      project: "",
      hasParent: false,
      since: this.now(),
      sends: 0,
      lastAt: 0,
    };
    this.pending.set(item.key, record);

    const session = await this.session(item.sessionID);
    record.project = this.project(session);
    record.hasParent = !!session?.parentID;
    record.sessionTitle = await this.rootTitle(session);

    await this.pushPending(item.key, 1);
  }

  async pushPending(key, attempt) {
    const item = this.pending.get(key);
    if (!item) return;

    const targets = this.deviceList("critical");
    if (!targets.length) return;

    const title =
      item.kind === "permission"
        ? attempt > 1
          ? `Still waiting: approval`
          : "Approval needed"
        : attempt > 1
          ? "Still waiting: a question"
          : "Question waiting";

    const line = item.line ? item.line : "The agent needs your input";
    const body = this.settings.privacy
      ? `${item.project} · ${attempt > 1 ? `reminder ${attempt - 1}` : "tap to respond"}`
      : `${line}\n${item.project}`;

    item.sends += 1;
    item.lastAt = this.now();

    const results = await this.pusher.send(this.deviceList("critical"), {
      kind: item.kind,
      level: "critical",
      title,
      body,
      tag: `nudge-${item.kind}-${item.sessionID}`,
      url: `/?attention=${encodeURIComponent(item.sessionID)}`,
      sessionID: item.sessionID,
      badge: this.pending.size,
    });

    const dead = results.filter((r) => r.gone).map((r) => r.device);
    if (dead.length) await this.pruneDead(dead);
  }

  async onIdle(sessionID) {
    if (!sessionID) return;
    this.clearPermissionPending(sessionID);
    if (this.finishTimers.has(sessionID)) clearTimeout(this.finishTimers.get(sessionID));

    const timer = setTimeout(() => {
      this.finishTimers.delete(sessionID);
      void this.pushFinish(sessionID);
    }, this.options.finishDelayMs);
    timer.unref?.();
    this.finishTimers.set(sessionID, timer);
  }

  async pushFinish(sessionID) {
    let session = this.sessions.get(sessionID);
    session = await this.api.session(sessionID).catch(() => session);
    if (!session) return;
    this.remember(session);

    // Still working (new prompt arrived), or it needs input (already pushed).
    if (this.isRunning(session)) {
      this.log(`finish skipped ${sessionID}: still running`);
      return;
    }
    const idle = session.time?.idle;
    if (!idle) {
      this.log(`finish skipped ${sessionID}: no idle timestamp`);
      return;
    }
    if (!this.settings.finishWhenViewed && idle <= (session.time?.viewed ?? 0)) {
      this.log(`finish skipped ${sessionID}: already viewed`);
      return;
    }
    if (this.anyPendingFor(sessionID)) {
      this.log(`finish skipped ${sessionID}: pending input`);
      return;
    }

    const key = `finish:${sessionID}:${idle}`;
    if (this.sent.has(key)) {
      this.log(`finish skipped ${sessionID}: duplicate`);
      return;
    }
    this.sent.set(key, this.now());

    if (session.parentID) return; // subagents report to their parent
    if (this.inQuietHours() && !this.settings.quietHours.criticalOnly) return;

    const project = this.project(session);
    const elapsed = session.time?.busy
      ? humanDuration(idle - session.time.busy)
      : undefined;
    const body = this.settings.privacy
      ? project
      : `${project}${elapsed ? ` · ${elapsed}` : ""}`;

    const results = await this.pusher.send(this.deviceList("finish"), {
      kind: "finish",
      level: this.settings.finishAlarm ? "critical" : "normal",
      alarm: this.settings.finishAlarm,
      title: "Finished",
      body,
      tag: `nudge-finish-${sessionID}`,
      url: `/?attention=${encodeURIComponent(sessionID)}`,
      sessionID,
      badge: 0,
    });
    if (this.settings.finishAlarm) {
      this.finishAlarms.set(key, { sessionID, idle, sends: 1, lastAt: this.now() });
    }
    const dead = results.filter((r) => r.gone).map((r) => r.device);
    if (dead.length) await this.pruneDead(dead);
  }

  async onFailure(sessionID, error, eventID) {
    if (!sessionID) return;
    const key = `fail:${sessionID}:${eventID ?? this.now()}`;
    if (this.sent.has(key)) return;
    this.sent.set(key, this.now());

    const session = await this.session(sessionID);
    if (session?.parentID) return;

    const message =
      error?.message ||
      (typeof error === "string" ? error : undefined) ||
      "The run stopped with an error.";
    const body = this.settings.privacy
      ? "An agent run failed"
      : `${message.slice(0, 140)}\n${this.project(session)}`;

    const results = await this.pusher.send(this.deviceList("failure"), {
      kind: "failure",
      level: "critical",
      title: "Run failed",
      body,
      tag: `nudge-fail-${sessionID}`,
      url: `/?attention=${encodeURIComponent(sessionID)}`,
      sessionID,
      badge: this.pending.size,
    });
    const dead = results.filter((r) => r.gone).map((r) => r.device);
    if (dead.length) await this.pruneDead(dead);
  }

  async onRetry(sessionID, status) {
    const key = `retry:${sessionID}`;
    const last = this.sent.get(key) ?? 0;
    if (this.now() - last < this.options.retryCooldownMs) return;
    this.sent.set(key, this.now());

    const session = await this.session(sessionID);
    if (session?.parentID) return;
    const body = this.settings.privacy
      ? `Retrying (attempt ${status.attempt})`
      : `${status.action?.title ?? status.message ?? "Provider retry"}\nattempt ${status.attempt}`;

    await this.pusher.send(this.deviceList("all"), {
      kind: "retry",
      level: "low",
      title: "Retrying",
      body,
      tag: `nudge-retry-${sessionID}`,
      url: `/?attention=${encodeURIComponent(sessionID)}`,
      sessionID,
    });
  }

  async sendTest() {
    this.log("test push requested");
    const results = await this.pusher.send(this.deviceList("all"), {
      kind: "test",
      level: "critical",
      title: "Nudge",
      body: "Bridge connected. This is what an alert feels like.",
      tag: "nudge-test",
      url: "/?attention=needs",
    });
    this.log(`test push: ${JSON.stringify(results)}`);
  }

  /* ---------------------------------------------------------------- */
  /* Repeat + reconcile                                                */
  /* ---------------------------------------------------------------- */

  async tick() {
    const now = this.now();
    for (const [key, item] of this.pending) {
      if (now - item.since > this.options.staleMs) {
        this.pending.delete(key);
        continue;
      }
      if (item.sends >= 1 + this.settings.maxRepeats) continue;
      if (now - item.lastAt < this.settings.repeatSeconds * 1000) continue;
      if (this.inQuietHours() && !this.settings.quietHours.criticalOnly) continue;
      await this.pushPending(key, item.sends + 1);
    }

    // Finish alarms: repeat until the session is viewed, running again, or the
    // cap is hit. This is the "can't miss it" behaviour; on Android the tag
    // replaces the previous notification and re-alerts.
    for (const [key, alarm] of this.finishAlarms) {
      const session = await this.api.session(alarm.sessionID).catch(() => undefined);
      if (!session) {
        this.finishAlarms.delete(key);
        continue;
      }
      this.remember(session);
      if (this.isRunning(session) || (this.acks[alarm.sessionID] ?? 0) >= alarm.idle) {
        this.finishAlarms.delete(key);
        continue;
      }
      if (alarm.sends >= this.settings.finishMaxRepeats) {
        this.finishAlarms.delete(key);
        continue;
      }
      if (now - alarm.lastAt < this.settings.finishRepeatSeconds * 1000) continue;

      alarm.sends += 1;
      alarm.lastAt = now;
      const project = this.project(session);
      await this.pusher.send(this.deviceList("finish"), {
        kind: "finish",
        level: "critical",
        alarm: true,
        title: "Still finished",
        body: this.settings.privacy ? project : `${project} · tap to open`,
        tag: `nudge-finish-${alarm.sessionID}`,
        url: `/?attention=${encodeURIComponent(alarm.sessionID)}`,
        sessionID: alarm.sessionID,
      });
    }

    // Forget old dedupe entries so the maps do not grow forever.
    for (const [key, at] of this.sent) {
      if (now - at > 24 * 3600_000) this.sent.delete(key);
    }
  }

  /**
   * Safety net for the finish rule: events can be missed (SSE drops, or a
   * server that reports idle only via session.status). Poll the newest
   * sessions and send any finish that has not been seen yet. Old idles are
   * marked as handled so a restart does not replay history.
   */
  async pollFinishes() {
    let sessions;
    try {
      sessions = await this.api.sessions(20);
    } catch {
      return;
    }
    for (const session of sessions) {
      this.remember(session);
      if (session.parentID) continue;
      if (this.isRunning(session)) continue;
      const idle = session.time?.idle;
      if (!idle) continue;
      if (!this.settings.finishWhenViewed && idle <= (session.time?.viewed ?? 0)) continue;

      const key = `finish:${session.id}:${idle}`;
      if (this.sent.has(key)) continue;
      if (this.now() - idle > 120_000) {
        this.sent.set(key, this.now());
        continue;
      }
      if (this.anyPendingFor(session.id)) continue;
      await this.pushFinish(session.id);
    }
  }

  /** After a reconnect: rebuild pending items we may have missed. */
  async reconcile() {    try {
      const sessions = await this.api.sessions(40);
      for (const s of sessions) this.remember(s);

      const candidates = sessions
        .filter((s) => this.isRunning(s) || (s.time?.idle ?? 0) > (s.time?.viewed ?? 0))
        .slice(0, 25);

      const known = new Set();
      for (const s of candidates) {
        const { permissions, forms } = await this.api.pending(s.id);
        for (const p of permissions) {
          const key = `perm:${p.id}`;
          known.add(key);
          if (!this.pending.has(key)) {
            await this.addPending({
              key,
              kind: "permission",
              id: p.id,
              sessionID: s.id,
              line: describePermission(p),
              message: p.message,
              level: "critical",
            });
          }
        }
        for (const f of forms) {
          const key = `form:${f.id}`;
          known.add(key);
          if (!this.pending.has(key)) {
            await this.addPending({
              key,
              kind: "form",
              id: f.id,
              sessionID: s.id,
              line: f.title,
              level: "critical",
            });
          }
        }
      }
      // Pending items no longer reported by the server are stale.
      for (const key of [...this.pending.keys()]) {
        if (key.startsWith("perm:") && !known.has(key)) this.pending.delete(key);
      }
      this.log(
        `reconciled: ${sessions.length} sessions, ${this.pending.size} pending, ${this.devices.size} devices`,
      );
    } catch (e) {
      this.log(`reconcile failed: ${e.message}`);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Helpers                                                           */
  /* ---------------------------------------------------------------- */

  deviceList(kind) {
    return [...this.devices.values()].filter((device) => {
      if (device.filters === "critical") return kind === "critical";
      if (device.filters === "finish") return kind === "finish" || kind === "failure";
      return true;
    });
  }

  isRunning(session) {
    const busy = session?.time?.busy;
    const idle = session?.time?.idle;
    if (!busy) return false;
    return idle == null || busy > idle;
  }

  anyPendingFor(sessionID) {
    for (const item of this.pending.values()) if (item.sessionID === sessionID) return true;
    return false;
  }

  clearPermissionPending(sessionID) {
    for (const [key, item] of this.pending) {
      if (item.sessionID === sessionID && item.kind === "permission") this.pending.delete(key);
    }
  }

  inQuietHours() {
    const q = this.settings.quietHours;
    if (!q?.enabled) return false;
    const minutes = (hhmm) => {
      const [h, m] = String(hhmm).split(":").map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    const now = new Date();
    const cur = now.getHours() * 60 + now.getMinutes();
    const start = minutes(q.start);
    const end = minutes(q.end);
    return start <= end ? cur >= start && cur < end : cur >= start || cur < end;
  }
}

function describePermission(p) {
  const resources = (p.resources ?? []).filter(Boolean);
  const target =
    resources.length > 3 ? `${resources.slice(0, 3).join(", ")} +${resources.length - 3}` : resources.join(", ");
  return target ? `${p.action}: ${target}` : p.action || "Tool approval";
}

function humanDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
