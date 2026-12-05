import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  isRunning,
  isUnseen,
  type Connection,
  type FormInfo,
  type MessageInfo,
  type SessionInfo,
  OpenCodeApi,
} from "./api";
import {
  applyEventToPending,
  buildSnapshot,
  WATCHED_EVENTS,
  type LiveMap,
  type PendingMap,
  type SessionView,
  type Snapshot,
} from "./state";
import { demoSeed, demoStep, type DemoState } from "./demo";

export type Status = "connecting" | "live" | "polling" | "error";

const POLL_MS = 4_000;

export function useMonitor(conn: Connection | null, demo: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [error, setError] = useState("");
  const [demoState, setDemoState] = useState<DemoState | null>(null);

  const api = useMemo(() => (conn && !demo ? new OpenCodeApi(conn) : null), [conn, demo]);
  const sessionsRef = useRef<SessionInfo[]>([]);
  const activeRef = useRef<Set<string>>(new Set());
  const pendingRef = useRef<PendingMap>({ permissions: {}, forms: {} });
  const liveRef = useRef<LiveMap>({});
  const toolCheckedRef = useRef<Record<string, number>>({});
  const fullSeedRef = useRef(true);

  const rebuild = useCallback(() => {
    setSnapshot(
      buildSnapshot(sessionsRef.current, pendingRef.current, activeRef.current, liveRef.current),
    );
  }, []);

  /* ---------------------------------------------------------------- */
  /* Demo mode                                                         */
  /* ---------------------------------------------------------------- */
  useEffect(() => {
    if (!demo) return;
    const seed = demoSeed();
    setDemoState(seed);
    setStatus("live");
    setError("");
    return () => setDemoState(null);
  }, [demo]);

  useEffect(() => {
    if (!demo || !demoState) return;
    const t = setInterval(() => {
      setDemoState((prev) => (prev ? demoStep(prev) : prev));
    }, 3_000);
    return () => clearInterval(t);
  }, [demo, demoState]);

  useEffect(() => {
    if (!demo || !demoState) return;
    setSnapshot(
      buildSnapshot(demoState.sessions, demoState.pending, new Set(demoState.active), demoState.live),
    );
  }, [demo, demoState]);

  /* ---------------------------------------------------------------- */
  /* Live mode: polling                                                */
  /* ---------------------------------------------------------------- */
  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const [sessions, active] = await Promise.all([
        api.sessions(40),
        api.active().catch(() => new Set<string>()),
      ]);
      sessionsRef.current = sessions;
      activeRef.current = active;

      const now = Date.now();
      const candidates = sessions
        .filter((s) => {
          if (isRunning(s, active) || isUnseen(s)) return true;
          if (pendingRef.current.permissions[s.id] || pendingRef.current.forms[s.id]) return true;
          return fullSeedRef.current && now - s.time.updated < 8 * 3_600_000;
        })
        .slice(0, 30)
        .map((s) => s.id);

      if (candidates.length) {
        const pending = await api.pendingFor(candidates);
        pendingRef.current = pending;
      }
      fullSeedRef.current = false;
      setStatus("live");
      setError("");
      rebuild();

      // Enrich running sessions with the tool they are using. The SSE event
      // does not carry the tool name reliably, so read the tail of the
      // transcript at most once every 15s per session.
      const nowTs = Date.now();
      for (const s of sessions) {
        if (!isRunning(s, active)) continue;
        if (nowTs - (toolCheckedRef.current[s.id] ?? 0) < 15_000) continue;
        if (liveRef.current[s.id]?.tool) continue;
        toolCheckedRef.current[s.id] = nowTs;
        void api
          .messages(s.id, 6)
          .then((msgs) => {
            const part = msgs
              .flatMap((m) => [...(m.content ?? [])].reverse())
              .find((p) => p.type === "tool" && typeof p.name === "string");
            if (part?.name) {
              liveRef.current[s.id] = { tool: part.name, at: Date.now() };
              rebuild();
            }
          })
          .catch(() => undefined);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      setStatus((s) => (s === "live" ? "polling" : "error"));
    }
  }, [api, rebuild]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let timer: number | undefined;

    const tick = async () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") {
        timer = window.setTimeout(tick, POLL_MS * 4);
        return;
      }
      await refresh();
      timer = window.setTimeout(tick, POLL_MS);
    };
    void tick();

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        fullSeedRef.current = true;
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [api, refresh]);

  /* ---------------------------------------------------------------- */
  /* Live mode: event stream                                           */
  /* ---------------------------------------------------------------- */
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    let closed = false;
    let retry = 0;
    let refreshTimer: number | undefined;

    const poke = (delay = 350) => {
      if (refreshTimer) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = undefined;
        void refresh();
      }, delay);
    };

    const run = async () => {
      while (!closed) {
        try {
          for await (const event of api.stream(WATCHED_EVENTS, controller.signal)) {
            retry = 0;
            setStatus("live");
            if (event.type === "session.tool.called") {
              const id = event.data?.sessionID as string | undefined;
              const native = event.data?.native as Record<string, unknown> | undefined;
              const name =
                (native?.name as string) ??
                (native?.tool as string) ??
                (event.data?.name as string) ??
                (event.data?.tool as string);
              if (id && name) liveRef.current[id] = { tool: name, at: Date.now() };
              continue;
            }
            if (
              event.type.startsWith("permission.") ||
              event.type.startsWith("form.") ||
              event.type === "session.idle"
            ) {
              pendingRef.current = applyEventToPending(pendingRef.current, event);
              poke(200);
              continue;
            }
            poke(600);
          }
        } catch {
          /* stream closed or rejected */
        }
        if (closed) return;
        retry = Math.min(retry + 1, 6);
        setStatus((s) => (s === "live" ? "polling" : s));
        await new Promise((r) => setTimeout(r, 800 * retry));
      }
    };
    void run();

    return () => {
      closed = true;
      controller.abort();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [api, refresh]);

  /* ---------------------------------------------------------------- */
  /* Actions                                                           */
  /* ---------------------------------------------------------------- */
  const mutateDemo = useCallback(
    (fn: (state: DemoState) => DemoState) => {
      setDemoState((prev) => (prev ? fn(prev) : prev));
    },
    [],
  );

  const approve = useCallback(
    async (view: SessionView, decision: "once" | "always" | "reject") => {
      const req = view.permissions[0];
      if (!req) return;
      if (demo) {
        mutateDemo((s) => ({
          ...s,
          pending: {
            ...s.pending,
            permissions: {
              ...s.pending.permissions,
              [view.session.id]: s.pending.permissions[view.session.id]?.filter((p) => p.id !== req.id) ?? [],
            },
          },
        }));
        return;
      }
      await api?.replyPermission(view.session.id, req.id, decision);
      pendingRef.current = {
        ...pendingRef.current,
        permissions: {
          ...pendingRef.current.permissions,
          [view.session.id]:
            pendingRef.current.permissions[view.session.id]?.filter((p) => p.id !== req.id) ?? [],
        },
      };
      rebuild();
      void refresh();
    },
    [api, demo, mutateDemo, rebuild, refresh],
  );

  const answer = useCallback(
    async (view: SessionView, form: FormInfo, values: Record<string, unknown>) => {
      if (demo) {
        mutateDemo((s) => ({
          ...s,
          pending: {
            ...s.pending,
            forms: {
              ...s.pending.forms,
              [view.session.id]: s.pending.forms[view.session.id]?.filter((f) => f.id !== form.id) ?? [],
            },
          },
        }));
        return;
      }
      await api?.replyForm(view.session.id, form.id, values);
      pendingRef.current = {
        ...pendingRef.current,
        forms: {
          ...pendingRef.current.forms,
          [view.session.id]: pendingRef.current.forms[view.session.id]?.filter((f) => f.id !== form.id) ?? [],
        },
      };
      rebuild();
      void refresh();
    },
    [api, demo, mutateDemo, rebuild, refresh],
  );

  const interrupt = useCallback(
    async (view: SessionView) => {
      if (demo) {
        mutateDemo((s) => ({
          ...s,
          active: s.active.filter((id) => id !== view.session.id),
          sessions: s.sessions.map((x) =>
            x.id === view.session.id
              ? { ...x, time: { ...x.time, idle: Date.now(), viewed: 0 } }
              : x,
          ),
        }));
        return;
      }
      await api?.interrupt(view.session.id);
      void refresh();
    },
    [api, demo, mutateDemo, refresh],
  );

  const markSeen = useCallback(
    async (view: SessionView) => {
      const idle = view.session.time.idle ?? Date.now();
      if (demo) {
        mutateDemo((s) => ({
          ...s,
          sessions: s.sessions.map((x) =>
            x.id === view.session.id ? { ...x, time: { ...x.time, viewed: idle } } : x,
          ),
        }));
        return;
      }
      await api?.markViewed(view.session.id, idle);
      // Explicit phone acknowledgement: the bridge repeats finish alarms until
      // this appears, even if the desktop app marks the session viewed.
      await api
        ?.patchMonitorMeta((meta) => {
          meta.acks = { ...(meta.acks ?? {}), [view.session.id]: idle };
        })
        .catch(() => undefined);
      sessionsRef.current = sessionsRef.current.map((s) =>
        s.id === view.session.id ? { ...s, time: { ...s.time, viewed: idle } } : s,
      );
      rebuild();
    },
    [api, demo, mutateDemo, rebuild],
  );

  const markAllSeen = useCallback(async () => {
    const unseen = snapshot?.views.filter((v) => v.unseen) ?? [];
    for (const v of unseen) await markSeen(v);
    if (demo) {
      mutateDemo((s) => ({
        ...s,
        sessions: s.sessions.map((x) =>
          x.time.idle ? { ...x, time: { ...x.time, viewed: x.time.idle } } : x,
        ),
      }));
    }
  }, [demo, markSeen, mutateDemo, snapshot]);

  const sendPrompt = useCallback(
    async (view: SessionView, text: string) => {
      if (!text.trim()) return;
      if (demo) {
        mutateDemo((s) => ({
          ...s,
          active: [...s.active, view.session.id],
          sessions: s.sessions.map((x) =>
            x.id === view.session.id
              ? { ...x, time: { ...x.time, busy: Date.now(), idle: undefined } }
              : x,
          ),
        }));
        return;
      }
      await api?.prompt(view.session.id, text.trim());
      void refresh();
    },
    [api, demo, mutateDemo, refresh],
  );

  const messages = useCallback(
    async (id: string): Promise<MessageInfo[]> => {
      if (demo) {
        return [
          {
            id: "demo_msg",
            type: "assistant",
            time: { created: Date.now() - 60_000 },
            content: [
              {
                type: "text",
                text: "Demo mode transcripts are illustrative. Connect a real server to see live message content.",
              },
            ],
          },
        ];
      }
      return (await api?.messages(id, 30)) ?? [];
    },
    [api, demo],
  );

  return {
    snapshot,
    status,
    error,
    api,
    refresh,
    approve,
    answer,
    interrupt,
    markSeen,
    markAllSeen,
    sendPrompt,
    messages,
  };
}

export type Monitor = ReturnType<typeof useMonitor>;
