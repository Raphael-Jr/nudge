import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ApiError,
  OpenCodeApi,
  describePermission,
  formatDuration,
  isUnseen,
  projectName,
  timeAgo,
  totalTokens,
  type Connection,
  type FormField,
  type FormInfo,
  type MessageInfo,
  type SessionInfo,
} from "./api";
import { useMonitor, type Monitor, type Status } from "./useMonitor";
import {
  clearDemo,
  deviceIdentity,
  isDemoPreferred,
  loadConnection,
  loadFilters,
  saveConnection,
  saveFilters,
  setDemoPreferred,
  type FilterMode,
} from "./store";
import { pushSupport, disablePush, enablePush, requestTestPush, updateFilters } from "./push";
import { primeAudio, startAlarm, stopAlarm, type AlarmHandle } from "./alarm";
import type { SessionView } from "./state";

/* ------------------------------------------------------------------ */
/* App shell                                                           */
/* ------------------------------------------------------------------ */

export default function App() {
  const [conn, setConn] = useState<Connection | null>(() => loadConnection());
  const [demo, setDemo] = useState(
    () =>
      new URLSearchParams(location.search).get("demo") === "1" ||
      (isDemoPreferred() && !loadConnection()),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [alarmFor, setAlarmFor] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const monitor = useMonitor(conn, demo);
  const now = useNow(1000);

  // When served by the same-origin front door, there is nothing to configure:
  // probe /healthz and connect with empty credentials. The Pages build gets
  // index.html here (not JSON), so it still shows the Connect screen.
  useEffect(() => {
    if (conn || demo) return;
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/healthz", { headers: { accept: "application/json" } });
        if (!res.ok) return;
        if (!(res.headers.get("content-type") ?? "").includes("application/json")) return;
        const body = (await res.json()) as { ok?: boolean };
        if (alive && body?.ok) {
          const next: Connection = { baseUrl: "", password: "" };
          saveConnection(next);
          setConn(next);
        }
      } catch {
        /* not the front door */
      }
    })();
    return () => {
      alive = false;
    };
  }, [conn, demo]);

  const view = useCallback(
    (id: string | null) => monitor.snapshot?.views.find((v) => v.session.id === id) ?? null,
    [monitor.snapshot],
  );

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4_000);
    return () => clearTimeout(t);
  }, [toast]);

  // Deep link from a push notification (?attention=<sessionID|needs>).
  const alarmHandled = useRef(false);
  useEffect(() => {
    if (!monitor.snapshot || alarmHandled.current) return;
    const params = new URLSearchParams(location.search);
    const target = params.get("attention");
    if (!target) return;
    alarmHandled.current = true;
    const pick =
      target === "needs"
        ? monitor.snapshot.views.find((v) => v.needs) ?? monitor.snapshot.views.find((v) => v.unseen)
        : monitor.snapshot.views.find((v) => v.session.id === target);
    if (pick) setAlarmFor(pick.session.id);
    history.replaceState({}, "", location.pathname);
  }, [monitor.snapshot]);

  // Alerts forwarded by the service worker while the app is open.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "attention" && typeof event.data.sessionID === "string") {
        setAlarmFor(event.data.sessionID);
      }
      if (event.data?.type === "refresh") void monitor.refresh();
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [monitor]);

  const connect = (next: Connection) => {
    saveConnection(next);
    setDemoPreferred(false);
    setConn(next);
    setDemo(false);
  };

  const startDemo = () => {
    setDemoPreferred(true);
    setDemo(true);
    setConn(null);
  };

  if (!conn && !demo) {
    return (
      <>
        <ConnectScreen onConnect={connect} onDemo={startDemo} />
        {toast && <Toast text={toast} />}
      </>
    );
  }

  const alarmView = view(alarmFor);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <Logo />
          <span>nudge</span>
        </div>
        <div className={`conn conn-${monitor.status}`} title={monitor.error || "Connected"}>
          <span className="conn-dot" />
          {connLabel(monitor.status, demo)}
        </div>
        <button className="icon-btn" aria-label="Settings" onClick={() => setSettingsOpen(true)}>
          <Gear />
        </button>
      </header>

      <main className="main">
        <Summary monitor={monitor} now={now} />

        {monitor.snapshot && monitor.snapshot.views.length === 0 && (
          <div className="empty">
            <div className="empty-mark">
              <Logo size={44} />
            </div>
            <h2>No sessions yet</h2>
            <p>Start an agent in OpenCode and it will appear here within a couple of seconds.</p>
          </div>
        )}

        {monitor.snapshot && (
          <>
            <AttentionSection monitor={monitor} onOpen={setDetailId} onToast={setToast} now={now} />
            <RunningSection
              monitor={monitor}
              onOpen={setDetailId}
              now={now}
              onAlarm={(id) => setAlarmFor(id)}
            />
            <DoneSection monitor={monitor} onOpen={setDetailId} />
          </>
        )}
      </main>

      <footer className="foot">
        <span>{demo ? "demo data" : monitor.snapshot ? `synced ${timeAgo(monitor.snapshot.at)}` : "connecting…"}</span>
        <span>{monitor.snapshot ? `${monitor.snapshot.total} sessions` : ""}</span>
      </footer>

      {detailId && view(detailId) && (
        <DetailSheet
          monitor={monitor}
          view={view(detailId)!}
          now={now}
          onClose={() => setDetailId(null)}
          onAlarm={() => setAlarmFor(detailId)}
          onToast={setToast}
        />
      )}

      {settingsOpen && (
        <SettingsSheet
          conn={conn}
          demo={demo}
          monitor={monitor}
          onClose={() => setSettingsOpen(false)}
          onDisconnect={() => {
            saveConnection(null);
            setConn(null);
            setDemo(false);
            setDemoPreferred(false);
            clearDemo();
            setSettingsOpen(false);
          }}
          onToast={setToast}
        />
      )}

      {alarmView && (
        <AlarmOverlay
          view={alarmView}
          onClose={() => setAlarmFor(null)}
          onOpen={() => {
            setDetailId(alarmView.session.id);
            setAlarmFor(null);
          }}
          onAcknowledge={() => void monitor.markSeen(alarmView)}
        />
      )}

      {toast && <Toast text={toast} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

function Summary({
  monitor,
  now,
}: {
  monitor: Monitor;
  now: number;
}) {
  const s = monitor.snapshot;
  const needs = s?.needs ?? 0;
  const running = s?.running ?? 0;
  const done = s?.done ?? 0;
  const longest = s?.views.filter((v) => v.running).sort((a, b) => a.since - b.since)[0];

  return (
    <section className={`hero panel ${needs ? "hero-alert" : running ? "hero-live" : "hero-clear"}`}>
      <i className="corner tl" />
      <i className="corner tr" />
      <i className="corner bl" />
      <i className="corner br" />
      <div className="hero-top">
        <span className="hero-kicker">
          {needs ? "attention required" : running ? "work in progress" : "all clear"}
        </span>
        <span className="hero-time">{new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      <div className="hero-body">
        <div className="hero-number">{String(needs || running).padStart(2, "0")}</div>
        <div className="hero-copy">
          <strong>{needs ? (needs === 1 ? "session needs you" : "sessions need you") : running ? "agents running" : "nothing running"}</strong>
          <span>
            {needs
              ? `${running} also working · ${done} finished unseen`
              : running
                ? longest
                  ? `oldest for ${formatDuration(now - longest.since)}`
                  : "starting up"
                : done
                  ? `${done} finished since you looked`
                  : "enjoy the quiet"}
          </span>
        </div>
      </div>
      <Meter views={s?.views ?? []} />
      <div className="hero-stats">
        <Stat label="working" value={running} tone="live" />
        <Stat label="needs you" value={needs} tone="warn" />
        <Stat label="unseen" value={done} tone="done" />
      </div>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={`stat stat-${tone} ${value ? "stat-on" : ""}`}>
      <b>{String(value).padStart(2, "0")}</b>
      <span>{label}</span>
    </div>
  );
}

/** One segment per session: the fastest read of "what is the machine doing". */
function Meter({ views }: { views: SessionView[] }) {
  if (!views.length) {
    return (
      <div className="meter" aria-hidden="true">
        <span className="meter-empty" />
      </div>
    );
  }
  return (
    <div className="meter" aria-hidden="true">
      {views.slice(0, 24).map((v) => {
        const state = v.needs
          ? v.needs === "permission"
            ? "danger"
            : "warn"
          : v.running
            ? "live"
            : v.recent
              ? "done"
              : "idle";
        return <span key={v.session.id} className={`meter-seg is-${state}`} />;
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Attention                                                           */
/* ------------------------------------------------------------------ */

function AttentionSection({
  monitor,
  onOpen,
  onToast,
  now,
}: {
  monitor: Monitor;
  onOpen: (id: string) => void;
  onToast: (s: string) => void;
  now: number;
}) {
  const views = (monitor.snapshot?.views ?? []).filter((v) => v.needs);
  if (!views.length) return null;
  return (
    <section className="section">
      <SectionHead title="Needs you" count={views.length} tone="warn" />
      <div className="stack">
        {views.map((v, i) => (
          <AttentionCard
            key={v.session.id}
            index={i + 1}
            view={v}
            monitor={monitor}
            now={now}
            onOpen={() => onOpen(v.session.id)}
            onToast={onToast}
          />
        ))}
      </div>
    </section>
  );
}

function AttentionCard({
  view,
  monitor,
  now,
  onOpen,
  onToast,
  index,
  compact,
}: {
  view: SessionView;
  monitor: Monitor;
  now: number;
  onOpen: () => void;
  onToast: (s: string) => void;
  index?: number;
  compact?: boolean;
}) {
  const permission = view.permissions[0];
  const form = view.forms[0];
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const init: Record<string, unknown> = {};
    form?.fields.forEach((f) => {
      if (f.default !== undefined) init[f.key] = f.default;
    });
    return init;
  });
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) onToast(ok);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={`card card-${permission ? "danger" : "warn"}`}>
      <div className="card-top">
        <span className="card-code">
          {compact ? "ACTION REQUIRED" : index ? `REQ ${String(index).padStart(2, "0")}` : "REQUEST"}
        </span>
        <span className={`pill pill-${permission ? "danger" : "warn"}`}>
          {permission ? "approval" : "question"}
        </span>
        <span className="card-when">{timeAgo(view.session.time.updated)}</span>
      </div>

      <button className="card-title" onClick={onOpen} hidden={compact}>
        {view.session.title ?? "Untitled session"}
      </button>
      <div className="card-project" hidden={compact}>
        {view.project}
        {view.subagents ? ` · ${view.subagents} subagents` : ""}
        {view.running ? ` · running ${formatDuration(now - view.since)}` : ""}
      </div>

      {permission && (
        <>
          <p className="card-line">{describePermission(permission)}</p>
          {permission.message && <p className="card-quote">{permission.message}</p>}
          <div className="actions">
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={() => run(() => monitor.approve(view, "reject"))}
            >
              Deny
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => run(() => monitor.approve(view, "once"), "Allowed once")}
            >
              Allow once
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => run(() => monitor.approve(view, "always"), "Always allowed")}
            >
              Always
            </button>
          </div>
        </>
      )}

      {!permission && form && (
        <>
          <h3 className="form-title">{form.title}</h3>
          <div className="fields">
            {form.fields.map((f) => (
              <Field
                key={f.key}
                field={f}
                value={values[f.key]}
                onChange={(v) => setValues((prev) => ({ ...prev, [f.key]: v }))}
              />
            ))}
          </div>
          <div className="actions">
            <button className="btn" disabled={busy} onClick={onOpen}>
              Open session
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => run(() => monitor.answer(view, form, values), "Answer sent")}
            >
              Send answer
            </button>
          </div>
        </>
      )}
    </article>
  );
}

function Field({
  field,
  value,
  onChange,
}: {
  field: FormField;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  if (field.hidden) return null;
  const label = field.title ?? field.key;
  const hint = field.description;

  if (field.type === "boolean") {
    return (
      <label className="field field-check">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />
        <span>
          <b>{label}</b>
          {hint && <em>{hint}</em>}
        </span>
      </label>
    );
  }

  if (field.type === "multiselect") {
    const selected = Array.isArray(value) ? (value as string[]) : [];
    return (
      <div className="field">
        <b>{label}</b>
        {hint && <em>{hint}</em>}
        <div className="chips">
          {(field.options ?? []).map((o) => {
            const on = selected.includes(o.value);
            return (
              <button
                key={o.value}
                type="button"
                className={`chip ${on ? "chip-on" : ""}`}
                onClick={() =>
                  onChange(on ? selected.filter((x) => x !== o.value) : [...selected, o.value])
                }
              >
                {o.label ?? o.value}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (field.type === "string" && field.options?.length) {
    return (
      <label className="field">
        <b>{label}</b>
        {hint && <em>{hint}</em>}
        <select value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose…</option>
          {field.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label ?? o.value}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (field.type === "string") {
    const long = (field.maxLength ?? 0) > 120;
    return (
      <label className="field">
        <b>{label}</b>
        {hint && <em>{hint}</em>}
        {long ? (
          <textarea
            rows={3}
            placeholder={field.placeholder}
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <input
            type={field.format === "email" ? "email" : field.format === "uri" ? "url" : "text"}
            placeholder={field.placeholder}
            value={(value as string) ?? ""}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </label>
    );
  }

  return (
    <label className="field">
      <b>{label}</b>
      {hint && <em>{hint}</em>}
      <input
        type="number"
        min={field.minimum}
        max={field.maximum}
        value={value === undefined || value === null ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
      />
    </label>
  );
}

/* ------------------------------------------------------------------ */
/* Lists                                                               */
/* ------------------------------------------------------------------ */

function RunningSection({
  monitor,
  onOpen,
  now,
  onAlarm,
}: {
  monitor: Monitor;
  onOpen: (id: string) => void;
  now: number;
  onAlarm: (id: string) => void;
}) {
  const views = (monitor.snapshot?.views ?? []).filter((v) => v.running && !v.needs);
  if (!views.length) return null;
  return (
    <section className="section">
      <SectionHead title="Running" count={views.length} tone="live" />
      <div className="stack">
        {views.map((v, i) => (
          <SessionRow key={v.session.id} index={i + 1} view={v} now={now} onOpen={() => onOpen(v.session.id)} onAlarm={() => onAlarm(v.session.id)} />
        ))}
      </div>
    </section>
  );
}

function DoneSection({ monitor, onOpen }: { monitor: Monitor; onOpen: (id: string) => void }) {
  const views = (monitor.snapshot?.views ?? []).filter((v) => v.recent && !v.running && !v.needs);
  if (!views.length) return null;
  return (
    <section className="section">
      <SectionHead
        title="Finished"
        count={views.length}
        tone="done"
        action={
          <button className="link-btn" onClick={() => void monitor.markAllSeen()}>
            mark all seen
          </button>
        }
      />
      <div className="stack">
        {views.map((v, i) => (
          <SessionRow key={v.session.id} index={i + 1} view={v} now={Date.now()} onOpen={() => onOpen(v.session.id)} />
        ))}
      </div>
    </section>
  );
}

function SessionRow({
  view,
  now,
  onOpen,
  onAlarm,
  index,
}: {
  view: SessionView;
  now: number;
  onOpen: () => void;
  onAlarm?: () => void;
  index: number;
}) {
  const t = view.session.tokens;
  return (
    <div className={`row row-${view.accent}`}>
      <button className="row-main" onClick={onOpen}>
        <span className="row-index">{String(index).padStart(2, "0")}</span>
        <span className={`pulse pulse-${view.accent}`} />
        <span className="row-body">
          <span className="row-title">{view.session.title ?? "Untitled session"}</span>
          <span className="row-meta">
            {view.project}
            {view.lastTool ? ` · ${view.lastTool}` : ""}
            {view.session.outcome === "failed" ? " · failed" : ""}
            {t ? ` · ${compactNumber(totalTokens(t))} tok` : ""}
          </span>
        </span>
        <span className="row-right">
          {view.running ? (
            <span className="elapsed">{formatDuration(now - view.since)}</span>
          ) : (
            <span className="muted">{timeAgo(view.session.time.idle ?? view.session.time.updated)}</span>
          )}
        </span>
      </button>
      {onAlarm && (
        <button className="row-bell" aria-label="Test alarm for this session" onClick={onAlarm}>
          <Bell />
        </button>
      )}
    </div>
  );
}

function SectionHead({
  title,
  count,
  tone,
  action,
}: {
  title: string;
  count: number;
  tone: string;
  action?: ReactNode;
}) {
  return (
    <div className="section-head" data-tone={tone}>
      <span className="section-mark" />
      <h2>{title}</h2>
      <span className="section-count">{String(count).padStart(2, "0")}</span>
      <span className="section-rule" />
      {action}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Detail sheet                                                        */
/* ------------------------------------------------------------------ */

function DetailSheet({
  monitor,
  view,
  now,
  onClose,
  onAlarm,
  onToast,
}: {
  monitor: Monitor;
  view: SessionView;
  now: number;
  onClose: () => void;
  onAlarm: () => void;
  onToast: (s: string) => void;
}) {
  const [messages, setMessages] = useState<MessageInfo[] | null>(null);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void monitor.messages(view.session.id).then((m) => alive && setMessages(m));
    return () => {
      alive = false;
    };
  }, [monitor, view.session.id]);

  const act = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) onToast(ok);
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  const origin = monitor.api?.origin ?? "";
  const text = lastText(messages ?? []);

  return (
    <Sheet onClose={onClose}>
      <div className="detail-head">
        <div>
          <span className={`pill pill-${view.accent}`}>
            {view.needs ? (view.needs === "permission" ? "approval" : "question") : view.running ? "running" : view.unseen ? "finished" : "idle"}
          </span>
          <h2 className="detail-title">{view.session.title ?? "Untitled session"}</h2>
          <div className="detail-sub">
            {view.project} · {view.session.agent ?? "agent"} ·{" "}
            {view.session.model ? `${view.session.model.providerID}/${view.session.model.id}` : "model"}
          </div>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <Close />
        </button>
      </div>

      <div className="detail-stats">
        <div>
          <b>{view.running ? formatDuration(now - view.since) : timeAgo(view.session.time.idle)}</b>
          <span>{view.running ? "running" : "finished"}</span>
        </div>
        <div>
          <b>{compactNumber(totalTokens(view.session.tokens))}</b>
          <span>tokens</span>
        </div>
        <div>
          <b>${(view.session.cost ?? 0).toFixed(2)}</b>
          <span>cost</span>
        </div>
        <div>
          <b>{view.subagents}</b>
          <span>subagents</span>
        </div>
      </div>

      {(view.needs || view.permissions.length > 0) && (
        <div className="stack">
          <AttentionCard view={view} monitor={monitor} now={now} onOpen={() => undefined} onToast={onToast} compact />
        </div>
      )}

      <div className="detail-section">
        <div className="detail-label">last activity</div>
        {messages === null ? (
          <div className="skeleton" />
        ) : text ? (
          <p className="transcript">{text.slice(0, 1_200)}</p>
        ) : (
          <p className="muted">No assistant text yet.</p>
        )}
      </div>

      <div className="detail-section">
        <div className="detail-label">send a follow-up</div>
        <div className="composer">
          <textarea
            rows={2}
            value={prompt}
            placeholder="Steer the agent from your phone…"
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button
            className="send"
            disabled={busy || !prompt.trim()}
            onClick={() =>
              act(async () => {
                await monitor.sendPrompt(view, prompt);
                setPrompt("");
              }, "Prompt sent")
            }
          >
            <Send />
          </button>
        </div>
      </div>

      <div className="detail-actions">
        {view.running && (
          <button className="btn btn-danger" disabled={busy} onClick={() => act(() => monitor.interrupt(view), "Interrupted")}>
            Stop agent
          </button>
        )}
        {view.unseen && (
          <button className="btn" disabled={busy} onClick={() => act(() => monitor.markSeen(view), "Marked seen")}>
            Mark seen
          </button>
        )}
        <button className="btn" onClick={onAlarm}>
          Alarm preview
        </button>
        {origin && (
          <a className="btn" href={origin} target="_blank" rel="noreferrer">
            Open OpenCode
          </a>
        )}
      </div>

      <div className="detail-foot">
        <span>session</span>
        <code>{view.session.id}</code>
        <button
          className="link-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(view.session.id);
            onToast("Session id copied");
          }}
        >
          copy
        </button>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function SettingsSheet({
  conn,
  demo,
  monitor,
  onClose,
  onDisconnect,
  onToast,
}: {
  conn: Connection | null;
  demo: boolean;
  monitor: Monitor;
  onClose: () => void;
  onDisconnect: () => void;
  onToast: (s: string) => void;
}) {
  const support = useMemo(() => pushSupport(), []);
  const [filters, setFilters] = useState<FilterMode>(() => loadFilters());
  const [pushBusy, setPushBusy] = useState(false);
  const [pushOn, setPushOn] = useState<boolean>(
    () => typeof Notification !== "undefined" && Notification.permission === "granted",
  );
  const device = useMemo(() => deviceIdentity(), []);
  const [quiet, setQuiet] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [finishAlways, setFinishAlways] = useState(false);
  const [finishAlarm, setFinishAlarm] = useState(true);

  const api = monitor.api;

  // Reflect the real pairing state, not just the browser permission: a device
  // pruned by the bridge (410) must show as off so the user can re-pair.
  useEffect(() => {
    if (!api) return;
    let alive = true;
    void api
      .monitorSession()
      .then((session) => {
        if (!alive) return;
        const devices = (session?.metadata?.monitor as { devices?: Record<string, unknown> } | undefined)?.devices;
        setPushOn(!!devices?.[device.id]);
        const settings = (session?.metadata?.monitor as { settings?: { finishWhenViewed?: boolean; finishAlarm?: boolean } } | undefined)?.settings;
        if (typeof settings?.finishWhenViewed === "boolean") setFinishAlways(settings.finishWhenViewed);
        if (typeof settings?.finishAlarm === "boolean") setFinishAlarm(settings.finishAlarm);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api, device.id]);

  const togglePush = async () => {
    if (!api) return;
    setPushBusy(true);
    try {
      if (pushOn) {
        await disablePush(api);
        setPushOn(false);
        onToast("Notifications off");
      } else {
        const d = await enablePush(api, filters);
        setPushOn(true);
        onToast(`Paired ${d.name} for push`);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : "Could not enable push");
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <Sheet onClose={onClose}>
      <div className="detail-head">
        <div>
          <span className="pill pill-idle">settings</span>
          <h2 className="detail-title">Monitor</h2>
          <div className="detail-sub">
            {demo ? "demo mode" : conn?.baseUrl || "local proxy"} · {device.name}
          </div>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <Close />
        </button>
      </div>

      <div className="settings-block">
        <div className="detail-label">notifications</div>
        {!support.ok ? (
          <div className="notice">
            <b>Not available here</b>
            <p>{support.reason}</p>
          </div>
        ) : (
          <>
            <div className="setting-row">
              <div>
                <b>Push to this device</b>
                <span>{pushOn ? "paired — the bridge will ping you" : "uses a local Web Push bridge"}</span>
              </div>
              <button className={`switch ${pushOn ? "switch-on" : ""}`} onClick={togglePush} disabled={pushBusy || !api}>
                <span />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <b>Notify me about</b>
                <span>critical = approvals &amp; questions</span>
              </div>
              <select
                value={filters}
                onChange={(e) => {
                  const f = e.target.value as FilterMode;
                  setFilters(f);
                  saveFilters(f);
                  if (api && pushOn) void updateFilters(api, f).catch(() => undefined);
                }}
              >
                <option value="all">Everything</option>
                <option value="critical">Critical only</option>
                <option value="finish">Finishes only</option>
              </select>
            </div>

            <div className="setting-row">
              <div>
                <b>Finish alerts</b>
                <span>also when I&apos;m looking at the session</span>
              </div>
              <button
                className={`switch ${finishAlways ? "switch-on" : ""}`}
                onClick={() => {
                  const next = !finishAlways;
                  setFinishAlways(next);
                  if (api)
                    void api
                      .patchMonitorMeta((meta) => {
                        meta.settings = { ...(meta.settings ?? {}), finishWhenViewed: next };
                      })
                      .catch(() => undefined);
                }}
              >
                <span />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <b>Repeat finish alarm</b>
                <span>every 30s until I open it</span>
              </div>
              <button
                className={`switch ${finishAlarm ? "switch-on" : ""}`}
                onClick={() => {
                  const next = !finishAlarm;
                  setFinishAlarm(next);
                  if (api)
                    void api
                      .patchMonitorMeta((meta) => {
                        meta.settings = { ...(meta.settings ?? {}), finishAlarm: next };
                      })
                      .catch(() => undefined);
                }}
              >
                <span />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <b>Quiet hours</b>
                <span>23:00 – 08:00, critical still rings</span>
              </div>
              <button
                className={`switch ${quiet ? "switch-on" : ""}`}
                onClick={() => {
                  setQuiet((q) => !q);
                  if (api)
                    void api
                      .patchMonitorMeta((meta) => {
                        meta.settings = {
                          ...(meta.settings ?? {}),
                          quietHours: { enabled: !quiet, start: "23:00", end: "08:00", criticalOnly: true },
                        };
                      })
                      .catch(() => undefined);
                }}
              >
                <span />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <b>Privacy mode</b>
                <span>push shows counts, not session titles</span>
              </div>
              <button
                className={`switch ${privacy ? "switch-on" : ""}`}
                onClick={() => {
                  setPrivacy((p) => !p);
                  if (api)
                    void api
                      .patchMonitorMeta((meta) => {
                        meta.settings = { ...(meta.settings ?? {}), privacy: !privacy };
                      })
                      .catch(() => undefined);
                }}
              >
                <span />
              </button>
            </div>

            <div className="settings-actions">
              <button
                className="btn"
                disabled={!api || !pushOn}
                onClick={() =>
                  api &&
                  requestTestPush(api)
                    .then(() => onToast("Test requested — watch your lock screen"))
                    .catch((e) => onToast(e.message))
            }
              >
                Send test push
              </button>
              <button className="btn" onClick={() => void testAlarm()}>
                Test alarm screen
              </button>
              <button className="btn" onClick={() => void testLocalNotification(onToast)}>
                Test local notification
              </button>
            </div>
          </>
        )}
      </div>

      <div className="settings-block">
        <div className="detail-label">connection</div>
        <div className="kv">
          <span>server</span>
          <code>{conn?.baseUrl || (demo ? "demo" : "this origin (dev proxy)")}</code>
        </div>
        <div className="kv">
          <span>status</span>
          <code>{monitor.status}</code>
        </div>
        <div className="kv">
          <span>device</span>
          <code>{device.id}</code>
        </div>
        {monitor.error && <div className="notice notice-error">{monitor.error}</div>}
        <div className="settings-actions">
          <button className="btn btn-danger" onClick={onDisconnect}>
            Disconnect
          </button>
        </div>
      </div>

      <div className="settings-block">
        <div className="detail-label">about</div>
        <p className="muted small">
          Nudge talks to your OpenCode server over HTTPS and never stores session content on
          any server of ours. There is no server of ours.
        </p>
      </div>

      <button className="sheet-grab" aria-label="Close" onClick={onClose} />
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Alarm                                                               */
/* ------------------------------------------------------------------ */

function AlarmOverlay({
  view,
  onClose,
  onOpen,
  onAcknowledge,
}: {
  view: SessionView;
  onClose: () => void;
  onOpen: () => void;
  onAcknowledge: () => void;
}) {
  const [handle, setHandle] = useState<AlarmHandle | null>(null);
  const [audible, setAudible] = useState(false);
  const [snoozed, setSnoozed] = useState(false);

  useEffect(() => {
    let alive = true;
    void startAlarm().then((h) => {
      if (!alive) {
        h.stop();
        return;
      }
      setHandle(h);
      setAudible(h.audible);
    });
    return () => {
      alive = false;
      stopAlarm();
    };
  }, []);

  const kind = view.needs ? "NEEDS YOU" : view.unseen ? "FINISHED" : "SESSION";

  return (
    <div
      className={`alarm alarm-${view.needs ? "danger" : "done"}`}
      onPointerDown={() => {
        if (!audible && handle) void handle.retryAudio().then(setAudible);
      }}
    >
      <div className="alarm-strip" />
      <div className="alarm-top">
        <span className="alarm-kicker">{kind}</span>
        <span className="alarm-clock">
          {new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </span>
      </div>

      <div className="alarm-body">
        <div className="alarm-icon">{view.needs ? <Alert /> : <Check />}</div>
        <h1>{view.session.title ?? "Untitled session"}</h1>
        <p className="alarm-project">{view.project}</p>
        {view.permissions[0] && <p className="alarm-line">{describePermission(view.permissions[0])}</p>}
        {view.forms[0] && <p className="alarm-line">{view.forms[0].title}</p>}
        {!audible && <p className="alarm-hint">tap anywhere to enable the alarm sound</p>}
      </div>

      <div className="alarm-actions">
        <button
          className="alarm-btn alarm-btn-primary"
          onClick={() => {
            onAcknowledge();
            stopAlarm();
            onOpen();
          }}
        >
          Open session
        </button>
        <button
          className="alarm-btn"
          onClick={() => {
            stopAlarm();
            setSnoozed(true);
            onClose();
            setTimeout(() => {
              /* one-shot in-app snooze; push handles the real escalation */
            }, 5 * 60_000);
          }}
        >
          Snooze 5 min
        </button>
        <button
          className="alarm-btn alarm-btn-quiet"
          onClick={() => {
            onAcknowledge();
            stopAlarm();
            onClose();
          }}
        >
          I&apos;m on it — stop
        </button>
      </div>
      {snoozed && <span className="sr-only">Snoozed</span>}
    </div>
  );
}

async function testAlarm() {
  primeAudio();
  const h = await startAlarm();
  setTimeout(() => {
    h.stop();
  }, 6_000);
}

/** Show a notification directly from the page: isolates OS/Chrome display from FCM delivery. */
async function testLocalNotification(onToast: (s: string) => void) {
  try {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification("Nudge local test", {
      body: "If you can see this, notifications display on this device.",
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      tag: "nudge-local-test",
    });
    onToast("Local notification sent");
  } catch (e) {
    onToast(e instanceof Error ? e.message : "Local notification failed");
  }
}

/* ------------------------------------------------------------------ */
/* Connect                                                             */
/* ------------------------------------------------------------------ */

function ConnectScreen({
  onConnect,
  onDemo,
}: {
  onConnect: (c: Connection) => void;
  onDemo: () => void;
}) {
  const [baseUrl, setBaseUrl] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const conn = { baseUrl: baseUrl.trim(), password };
      await new OpenCodeApi(conn).info();
      onConnect(conn);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="connect">
      <div className="connect-card">
        <i className="corner tl" />
        <i className="corner tr" />
        <i className="corner bl" />
        <i className="corner br" />
        <Logo size={48} />
        <h1>Nudge</h1>
        <p className="connect-sub">
          A pocket command center for your agents. Watch sessions, approve tool calls and answer
          questions from anywhere.
        </p>

        <label className="field">
          <b>Server URL</b>
          <em>Your tunnel or Tailscale URL. Leave empty when this app is served by the OpenCode machine.</em>
          <input
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            placeholder="https://your-box.opentunnel.app"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </label>

        <label className="field">
          <b>Server password</b>
          <em>From <code>opencode service get password</code>.</em>
          <input
            type="password"
            placeholder="••••••••••••"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
        </label>

        {error && <div className="notice notice-error">{error}</div>}

        <button className="btn btn-primary btn-wide" disabled={busy} onClick={submit}>
          {busy ? "Connecting…" : "Connect"}
        </button>
        <button className="link-btn" onClick={onDemo}>
          or preview with demo data
        </button>

        <div className="connect-help">
          <b>Reach it from anywhere</b>
          <p>
            On the computer running OpenCode: <code>opencode pair --remote</code>. That exposes the
            server end-to-end encrypted behind a password. Tailscale works the same way.
          </p>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

function Sheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    document.body.classList.add("sheet-open");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("sheet-open");
    };
  }, [onClose]);

  return (
    <div className="sheet-wrap">
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true">
        <div className="sheet-grab" />
        {children}
      </div>
    </div>
  );
}

function Toast({ text }: { text: string }) {
  return (
    <div className="toast" role="status">
      {text}
    </div>
  );
}

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function explain(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "Wrong password (401).";
    if (e.status === 404) return "That URL answered, but not like an OpenCode server.";
    return `Server said ${e.status}: ${e.message.slice(0, 160)}`;
  }
  if (e instanceof TypeError)
    return "Could not reach the server. On mobile this is usually CORS: allow this app's origin with `opencode service set cors <origin>`.";
  return e instanceof Error ? e.message : "Unknown error";
}

function connLabel(status: Status, demo: boolean) {
  if (demo) return "demo";
  switch (status) {
    case "live":
      return "live";
    case "polling":
      return "syncing";
    case "error":
      return "offline";
    default:
      return "connecting";
  }
}

function compactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function lastText(messages: MessageInfo[]): string | undefined {
  for (const m of messages) {
    if (m.type !== "assistant") continue;
    const parts = [...(m.content ?? [])].reverse();
    for (const p of parts) if (p.type === "text" && p.text?.trim()) return p.text.trim();
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */

function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true">
      <rect width="512" height="512" rx="116" fill="#141311" />
      <path d="M150 190l58 66-58 66" fill="none" stroke="#ece7db" strokeWidth="34" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M250 322h118" fill="none" stroke="#ece7db" strokeWidth="34" strokeLinecap="round" />
      <rect x="356" y="124" width="52" height="52" fill="#b6e36b" />
    </svg>
  );
}
const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
function Gear() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" {...stroke}>
      <circle cx="12" cy="12" r="3.1" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15.1 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.09a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03z" />
    </svg>
  );
}
function Chevron() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" {...stroke}>
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}
function Close() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" {...stroke}>
      <path d="M5 5l14 14M19 5L5 19" />
    </svg>
  );
}
function Bell() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke}>
      <path d="M6 9a6 6 0 1112 0c0 5 2 6 2 6H4s2-1 2-6M10 20a2 2 0 004 0" />
    </svg>
  );
}
function Send() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" {...stroke}>
      <path d="M4 12l16-8-6 16-2-6-8-2z" />
    </svg>
  );
}
function Alert() {
  return (
    <svg width="40" height="40" viewBox="0 0 24 24" {...stroke}>
      <path d="M12 3l9 16H3l9-16zM12 9v4M12 16.5v.01" />
    </svg>
  );
}
function Check() {
  return (
    <svg width="40" height="40" viewBox="0 0 24 24" {...stroke}>
      <path d="M4 12.5l5 5L20 6.5" />
    </svg>
  );
}
