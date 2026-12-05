/** Small HTTP + SSE client for the OpenCode V2 API. */

import { basic } from "./discover.mjs";

export class OpenCodeHttp {
  constructor({ url, password }) {
    this.url = url.replace(/\/+$/, "");
    this.password = password;
  }

  async request(path, init = {}, timeoutMs = 15_000) {
    const res = await fetch(`${this.url}${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        authorization: basic(this.password),
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${text.slice(0, 200)}`);
    }
    if (res.status === 204) return undefined;
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  }

  async sessions(limit = 60) {
    const r = await this.request(`/api/session?limit=${limit}&order=desc`);
    return (r.data ?? []).filter((s) => !s.time?.archived);
  }

  async session(id) {
    const r = await this.request(`/api/session/${id}`);
    return r.data;
  }

  async active() {
    const r = await this.request("/api/session/active");
    return new Set(Object.keys(r.data ?? {}));
  }

  async pending(sessionID) {
    const [p, f] = await Promise.all([
      this.request(`/api/session/${sessionID}/permission`).then((r) => r.data ?? []).catch(() => []),
      this.request(`/api/session/${sessionID}/form`).then((r) => r.data ?? []).catch(() => []),
    ]);
    return { permissions: p, forms: f };
  }

  async monitorSession() {
    const r = await this.request(`/api/session?search=Nudge%20Device%20Sync&limit=20`);
    return (r.data ?? []).find((s) => s.title === "Nudge Device Sync");
  }

  async updateMetadata(sessionID, metadata) {
    await this.request(`/api/session/${sessionID}`, {
      method: "PATCH",
      body: JSON.stringify({ metadata }),
    });
  }

  /**
   * Stream events. The server is volatile by contract: a slow consumer is
   * disconnected and missed events are not replayed, so callers must reconcile.
   */
  async *events(types, signal) {
    const query = types?.length ? "?" + types.map((t) => `types=${t}`).join("&") : "";
    const res = await fetch(`${this.url}/api/event${query}`, {
      headers: { authorization: basic(this.password), accept: "text/event-stream" },
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`event stream → ${res.status}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const data = chunk
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          try {
            yield JSON.parse(data);
          } catch {
            /* heartbeat */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}

export const WATCH = [
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
  "session.created",
  "session.idle",
  "session.status",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.metadata.updated",
  "session.deleted",
  "session.renamed",
];
