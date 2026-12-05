/**
 * Thin, dependency-free client for the OpenCode V2 HTTP API.
 *
 * Everything the monitor needs is in this file so the app stays portable:
 * one fetch wrapper, Basic auth, an SSE reader (EventSource cannot send
 * Authorization headers), and typed calls for sessions, permissions and forms.
 */

export type Connection = {
  /** e.g. https://xyz.opentunnel.app — empty string means "same origin" (dev proxy). */
  baseUrl: string;
  password: string;
};

export type SessionTime = {
  created: number;
  updated: number;
  busy?: number;
  idle?: number;
  viewed?: number;
  archived?: number;
};

export type TokenUsage = {
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
};

export type SessionInfo = {
  id: string;
  parentID?: string;
  projectID: string;
  agent?: string;
  model?: { id: string; providerID: string; variant?: string };
  cost?: number;
  tokens?: TokenUsage;
  outcome?: "succeeded" | "failed" | "interrupted";
  time: SessionTime;
  title?: string;
  subpath?: string;
  metadata?: Record<string, unknown>;
  location: { directory: string };
};

export type PermissionRequest = {
  id: string;
  sessionID: string;
  action: string;
  resources?: string[];
  save?: string[];
  message?: string;
  metadata?: Record<string, unknown>;
  source?: { type: string; messageID: string; id: string };
};

export type FormOption = { value: string; label?: string; description?: string };

export type FormField = {
  key: string;
  type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external";
  title?: string;
  description?: string;
  required?: boolean;
  hidden?: boolean;
  options?: FormOption[];
  default?: unknown;
  format?: string;
  placeholder?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  url?: string;
};

export type FormInfo = {
  id: string;
  sessionID: string;
  title: string;
  fields: FormField[];
  metadata?: Record<string, unknown>;
};

export type MessagePart = {
  type: string;
  text?: string;
  name?: string;
  tool?: string;
  state?: { status?: string; title?: string; input?: unknown; output?: unknown };
  [key: string]: unknown;
};

export type MessageInfo = {
  id: string;
  type: string;
  agent?: string;
  time?: { created?: number; completed?: number };
  content?: MessagePart[];
};

export type ServerEvent = {
  id?: string;
  type: string;
  created?: number;
  data?: Record<string, any>;
};

export type MonitorDevice = {
  id: string;
  name: string;
  platform: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  vapid: { publicKey: string; privateKey: string };
  createdAt: number;
  filters: "all" | "critical" | "finish";
};

export type MonitorSettings = {
  repeatSeconds: number;
  maxRepeats: number;
  quietHours: { enabled: boolean; start: string; end: string; criticalOnly: boolean };
  privacy: boolean;
  /** Also send a finish push when the session was already viewed. */
  finishWhenViewed: boolean;
  /** Repeat finish pushes until the session is viewed/acknowledged. */
  finishAlarm: boolean;
  finishRepeatSeconds: number;
  finishMaxRepeats: number;
};

export type MonitorMeta = {
  v: number;
  devices?: Record<string, MonitorDevice>;
  vapid?: { publicKey: string; privateKey: string };
  settings?: Partial<MonitorSettings>;
  /** sessionID → idle timestamp the user acknowledged on the phone. */
  acks?: Record<string, number>;
  testAt?: number;
};

export const MONITOR_SESSION_TITLE = "Nudge Device Sync";

/** Error carrying the HTTP status so the UI can explain 401 vs CORS vs 404. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const basic = (password: string) => "Basic " + btoa(`opencode:${password}`);

export function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}${path}`;
}

export class OpenCodeApi {
  constructor(readonly conn: Connection) {}

  get origin(): string {
    if (this.conn.baseUrl) return this.conn.baseUrl.replace(/\/+$/, "");
    return typeof location !== "undefined" ? location.origin : "";
  }

  async request<T>(path: string, init: RequestInit = {}, timeoutMs = 20_000): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(joinUrl(this.origin, path), {
        ...init,
        signal: init.signal ?? controller.signal,
        headers: {
          authorization: basic(this.conn.password),
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(init.headers as Record<string, string> | undefined),
        },
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new ApiError(body || res.statusText, res.status);
      }
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      return (text ? JSON.parse(text) : undefined) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  info() {
    return this.request<{ version: string; hostname: string; urls: string[] }>("/api/info");
  }

  async sessions(limit = 60): Promise<SessionInfo[]> {
    const r = await this.request<{ data: SessionInfo[] }>(
      `/api/session?limit=${limit}&order=desc`,
    );
    return (r.data ?? []).filter((s) => !s.time?.archived);
  }

  async active(): Promise<Set<string>> {
    const r = await this.request<{ data: Record<string, { type: string }> }>(
      "/api/session/active",
    );
    return new Set(Object.keys(r.data ?? {}));
  }

  session(id: string) {
    return this.request<{ data: SessionInfo }>(`/api/session/${id}`).then((r) => r.data);
  }

  updateSession(id: string, patch: { title?: string; metadata?: Record<string, unknown> }) {
    return this.request<void>(`/api/session/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  }

  async createSession(input: { title: string; metadata?: Record<string, unknown> }) {
    const r = await this.request<{ data: SessionInfo }>("/api/session", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return r.data;
  }

  permissions(sessionID: string) {
    return this.request<{ data: PermissionRequest[] }>(
      `/api/session/${sessionID}/permission`,
    ).then((r) => r.data ?? []);
  }

  forms(sessionID: string) {
    return this.request<{ data: FormInfo[] }>(`/api/session/${sessionID}/form`).then(
      (r) => r.data ?? [],
    );
  }

  replyPermission(
    sessionID: string,
    requestID: string,
    decision: "once" | "always" | "reject",
    message?: string,
  ) {
    return this.request<void>(`/api/session/${sessionID}/permission/${requestID}/reply`, {
      method: "POST",
      body: JSON.stringify({ decision, message }),
    });
  }

  replyForm(sessionID: string, formID: string, answer: Record<string, unknown>) {
    return this.request<void>(`/api/session/${sessionID}/form/${formID}/reply`, {
      method: "POST",
      body: JSON.stringify({ answer }),
    });
  }

  cancelForm(sessionID: string, formID: string, message?: string) {
    return this.request<void>(`/api/session/${sessionID}/form/${formID}/cancel`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
  }

  interrupt(sessionID: string) {
    return this.request<{ data?: { interrupted?: boolean } }>(
      `/api/session/${sessionID}/interrupt`,
      { method: "POST" },
    );
  }

  markViewed(sessionID: string, idle: number) {
    return this.request<void>(`/api/session/${sessionID}/view`, {
      method: "POST",
      body: JSON.stringify({ idle }),
    });
  }

  prompt(sessionID: string, text: string) {
    return this.request<unknown>(`/api/session/${sessionID}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }

  messages(sessionID: string, limit = 40) {
    return this.request<{ data: MessageInfo[] }>(
      `/api/session/${sessionID}/message?limit=${limit}&order=desc`,
    ).then((r) => r.data ?? []);
  }

  /**
   * Fetch pending permissions and forms for a set of sessions with bounded
   * concurrency. Seeding the live event state needs this once per connect.
   */
  async pendingFor(sessionIDs: string[], concurrency = 6) {
    const permissions: Record<string, PermissionRequest[]> = {};
    const forms: Record<string, FormInfo[]> = {};
    let i = 0;
    const workers = Array.from({ length: Math.min(concurrency, sessionIDs.length) }, async () => {
      while (i < sessionIDs.length) {
        const id = sessionIDs[i++];
        const [p, f] = await Promise.all([
          this.permissions(id).catch(() => [] as PermissionRequest[]),
          this.forms(id).catch(() => [] as FormInfo[]),
        ]);
        if (p.length) permissions[id] = p;
        if (f.length) forms[id] = f;
      }
    });
    await Promise.all(workers);
    return { permissions, forms };
  }

  /** Locate the shared "monitor" session that holds device + settings metadata. */
  async monitorSession(): Promise<SessionInfo | undefined> {
    const r = await this.request<{ data: SessionInfo[] }>(
      `/api/session?search=${encodeURIComponent(MONITOR_SESSION_TITLE)}&limit=20`,
    );
    return (r.data ?? []).find((s) => s.title === MONITOR_SESSION_TITLE);
  }

  async ensureMonitorSession(): Promise<SessionInfo> {
    const existing = await this.monitorSession();
    if (existing) return existing;
    return this.createSession({ title: MONITOR_SESSION_TITLE, metadata: { monitor: { v: 1 } } });
  }

  /** Read + merge monitor metadata without clobbering other devices. */
  async patchMonitorMeta(mutate: (meta: MonitorMeta) => void): Promise<MonitorMeta> {
    const session = await this.ensureMonitorSession();
    const current = (session.metadata?.monitor ?? { v: 1 }) as MonitorMeta;
    const next: MonitorMeta = structuredClone(current);
    next.v = 1;
    mutate(next);
    await this.updateSession(session.id, {
      metadata: { ...(session.metadata ?? {}), monitor: next },
    });
    return next;
  }

  /**
   * Subscribe to the server event stream. EventSource cannot set an
   * Authorization header, so we parse the SSE framing from fetch().
   */
  async *stream(
    types: string[],
    signal: AbortSignal,
  ): AsyncGenerator<ServerEvent, void, unknown> {
    const query = types.length ? "?" + types.map((t) => `types=${encodeURIComponent(t)}`).join("&") : "";
    const res = await fetch(joinUrl(this.origin, `/api/event${query}`), {
      headers: { authorization: basic(this.conn.password), accept: "text/event-stream" },
      signal,
    });
    if (!res.ok || !res.body) throw new ApiError("event stream rejected", res.status);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const data = chunk
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          try {
            yield JSON.parse(data) as ServerEvent;
          } catch {
            /* heartbeat or partial frame */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

export function projectName(session: SessionInfo): string {
  const dir = session.location?.directory ?? "";
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || dir || "unknown";
}

export function isRunning(session: SessionInfo, active?: Set<string>): boolean {
  if (active?.has(session.id)) return true;
  const busy = session.time?.busy;
  const idle = session.time?.idle;
  if (!busy) return false;
  return idle == null || busy > idle;
}

export function isUnseen(session: SessionInfo): boolean {
  const idle = session.time?.idle;
  if (!idle) return false;
  return idle > (session.time?.viewed ?? 0);
}

/** "Finished while you were away" only stays interesting for a couple of days. */
export const RECENT_DONE_MS = 48 * 3_600_000;

export function isRecentDone(session: SessionInfo): boolean {
  const idle = session.time?.idle;
  return !!idle && isUnseen(session) && Date.now() - idle < RECENT_DONE_MS;
}

export function totalTokens(tokens?: TokenUsage): number {
  if (!tokens) return 0;
  return tokens.input + tokens.output + tokens.reasoning + (tokens.cache?.read ?? 0);
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

export function timeAgo(ts?: number): string {
  if (!ts) return "—";
  const d = Date.now() - ts;
  if (d < 45_000) return "just now";
  if (d < 3_600_000) return `${Math.round(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.round(d / 3_600_000)}h ago`;
  return `${Math.round(d / 86_400_000)}d ago`;
}

/** One-line human summary of a permission request. */
export function describePermission(p: PermissionRequest): string {
  const res = (p.resources ?? []).filter(Boolean);
  const target = res.length > 3 ? `${res.slice(0, 3).join(", ")} +${res.length - 3}` : res.join(", ");
  return target ? `${p.action}: ${target}` : p.action;
}

export function lastAssistantText(messages: MessageInfo[]): string | undefined {
  for (const m of messages) {
    if (m.type !== "assistant") continue;
    const parts = [...(m.content ?? [])].reverse();
    for (const part of parts) {
      if (part.type === "text" && part.text?.trim()) return part.text.trim();
    }
  }
  return undefined;
}
