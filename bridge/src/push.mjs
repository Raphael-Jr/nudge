/** Web Push sender. One VAPID identity per paired device (generated in the PWA). */

import crypto from "node:crypto";
import webpush from "web-push";

/**
 * web-push expects the VAPID private key as a URL-safe base64 raw 32-byte
 * scalar, not a PEM. The PWA stores PKCS#8 DER, so export the JWK `d` value.
 */
function privateKeyBase64Url(base64Der) {
  const der = Buffer.from(base64Der, "base64");
  const key = crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const jwk = key.export({ format: "jwk" });
  if (!jwk.d) throw new Error("Not a P-256 private key");
  return jwk.d;
}

export class Pusher {
  constructor(log = () => {}) {
    this.log = log;
    this.dead = new Set();
  }

  /**
   * @param {Array<{id:string,name:string,endpoint:string,keys:{p256dh:string,auth:string},vapid:{publicKey:string,privateKey:string}}>} devices
   * @param {object} payload
   */
  async send(devices, payload) {
    const body = JSON.stringify(payload);
    const results = [];
    for (const device of devices) {
      if (this.dead.has(device.id)) continue;
      try {
        const res = await webpush.sendNotification(
          { endpoint: device.endpoint, keys: device.keys },
          body,
          {
            vapidDetails: {
              subject: process.env.VAPID_SUBJECT || "mailto:nudge@localhost",
              publicKey: device.vapid.publicKey,
              privateKey: privateKeyBase64Url(device.vapid.privateKey),
            },
            TTL: payload.level === "critical" ? 6 * 3600 : 3600,
            urgency: payload.level === "critical" ? "high" : "normal",
          },
        );
        this.log(
          `push → ${device.name} (${payload.kind ?? "notice"}) ${res?.statusCode ?? ""}`.trim(),
        );
        results.push({ device: device.id, ok: true, status: res?.statusCode });
      } catch (e) {
        const status = e?.statusCode;
        if (status === 404 || status === 410) {
          this.log(`device ${device.name} is gone (${status}) — pruning`);
          this.dead.add(device.id);
          results.push({ device: device.id, ok: false, gone: true });
        } else {
          this.log(`push failed for ${device.name}: ${status ?? ""} ${e?.message ?? e}`);
          results.push({ device: device.id, ok: false, error: String(e?.message ?? e) });
        }
      }
    }
    return results;
  }
}

export function summarize(results) {
  const ok = results.filter((r) => r.ok).length;
  const gone = results.filter((r) => r.gone).length;
  return { ok, gone, failed: results.length - ok - gone };
}
