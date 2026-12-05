/** Tiny persistence helpers. Everything stays on this device. */

import type { Connection } from "./api";

const K = {
  conn: "nudge.connection",
  device: "nudge.device",
  vapid: "nudge.vapid",
  filters: "nudge.filters",
  demo: "nudge.demo",
} as const;

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode / quota */
  }
}

export const loadConnection = () => read<Connection>(K.conn);
export const saveConnection = (c: Connection | null) =>
  c ? write(K.conn, c) : localStorage.removeItem(K.conn);

export type DeviceIdentity = { id: string; name: string };

export function deviceIdentity(): DeviceIdentity {
  const existing = read<DeviceIdentity>(K.device);
  if (existing?.id) return existing;
  const id = "dev_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const ua = navigator.userAgent;
  const name = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Macintosh/i.test(ua)
          ? "Mac"
          : "Browser";
  const next = { id, name };
  write(K.device, next);
  return next;
}

export type VapidKeys = { publicKey: string; privateKey: string };

export const loadVapid = () => read<VapidKeys>(K.vapid);
export const saveVapid = (v: VapidKeys) => write(K.vapid, v);

export type FilterMode = "all" | "critical" | "finish";
export const loadFilters = () => read<FilterMode>(K.filters) ?? "all";
export const saveFilters = (f: FilterMode) => write(K.filters, f);
export const clearDemo = () => localStorage.removeItem(K.demo);

export const isDemoPreferred = () => localStorage.getItem(K.demo) === "1";
export const setDemoPreferred = (on: boolean) =>
  on ? localStorage.setItem(K.demo, "1") : localStorage.removeItem(K.demo);
