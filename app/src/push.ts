/**
 * Web Push subscription + monitor metadata registration.
 *
 * Nothing is sent to a third-party service: the PWA generates its own VAPID
 * keypair, subscribes with the browser's push service, and writes the
 * subscription into the OpenCode "monitor" session metadata. The local bridge
 * reads it from there and signs pushes with the same private key.
 */

import type { MonitorDevice, MonitorMeta, OpenCodeApi } from "./api";
import {
  deviceIdentity,
  loadVapid,
  saveVapid,
  type FilterMode,
  type VapidKeys,
} from "./store";

export function urlBase64ToBytes(input: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (input.length % 4)) % 4);
  const base64 = (input + pad).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function bytesToUrlBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export type PushSupport =
  | { ok: true; installed: boolean; platform: "ios" | "android" | "desktop" }
  | { ok: false; reason: string; installHint?: boolean };

export function pushSupport(): PushSupport {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/i.test(ua);
  const android = /Android/i.test(ua);
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;

  if (!("serviceWorker" in navigator)) return { ok: false, reason: "No service worker support." };
  if (!("PushManager" in window)) {
    if (ios && !standalone)
      return {
        ok: false,
        reason: "On iPhone, push notifications only work after Add to Home Screen.",
        installHint: true,
      };
    return { ok: false, reason: "This browser does not expose the Push API." };
  }
  if (ios && !standalone)
    return {
      ok: false,
      reason: "Open this page in Safari → Share → Add to Home Screen, then enable notifications from the installed app.",
      installHint: true,
    };
  return { ok: true, installed: standalone, platform: ios ? "ios" : android ? "android" : "desktop" };
}

async function keys(): Promise<VapidKeys> {
  const existing = loadVapid();
  if (existing?.publicKey && existing?.privateKey) return existing;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const next = { publicKey: bytesToUrlBase64(rawPub), privateKey: bytesToBase64(pkcs8) };
  saveVapid(next);
  return next;
}

export async function enablePush(
  api: OpenCodeApi,
  filters: FilterMode,
): Promise<MonitorDevice> {
  const support = pushSupport();
  if (!support.ok) throw new Error(support.reason);

  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted.");

  const vapid = await keys();
  const reg = await navigator.serviceWorker.ready;

  // Always rotate the endpoint. A stale subscription (410 from FCM) is
  // indistinguishable from a live one in the browser, and reusing it means
  // the bridge keeps pushing into a dead endpoint.
  const existing = await reg.pushManager.getSubscription();
  if (existing) await existing.unsubscribe();

  const subscription = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToBytes(vapid.publicKey),
  });

  const json = subscription.toJSON() as {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  };
  const identity = deviceIdentity();
  const device: MonitorDevice = {
    id: identity.id,
    name: identity.name,
    platform: support.platform,
    endpoint: json.endpoint,
    keys: json.keys,
    vapid,
    createdAt: Date.now(),
    filters,
  };

  await api.patchMonitorMeta((meta: MonitorMeta) => {
    meta.devices = meta.devices ?? {};
    meta.devices[device.id] = device;
    meta.vapid = vapid;
  });
  return device;
}

export async function disablePush(api: OpenCodeApi): Promise<void> {
  const identity = deviceIdentity();
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    await sub?.unsubscribe();
  } catch {
    /* noop */
  }
  await api.patchMonitorMeta((meta) => {
    if (meta.devices) delete meta.devices[identity.id];
  });
}

export async function updateFilters(api: OpenCodeApi, filters: FilterMode): Promise<void> {
  const identity = deviceIdentity();
  await api.patchMonitorMeta((meta) => {
    const device = meta.devices?.[identity.id];
    if (device) device.filters = filters;
  });
}

/** Ask the bridge for a real end-to-end test push. */
export async function requestTestPush(api: OpenCodeApi): Promise<void> {
  await api.patchMonitorMeta((meta) => {
    meta.testAt = Date.now();
  });
}
