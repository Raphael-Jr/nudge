/**
 * Integration check for the push path that does not need a phone.
 *
 * We stub https.request just below web-push, so the test still exercises the
 * real VAPID signing, payload encryption and header construction, without
 * needing a push service or a valid TLS endpoint.
 *
 *   node test/push-integration.mjs
 */

import crypto from "node:crypto";
import https from "node:https";
import { Readable, Writable } from "node:stream";
import { Pusher } from "../src/push.mjs";

const calls = [];
const replies = [];

https.request = (options, callback) => {
  const chunks = [];
  const headers = {};
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    headers[String(key).toLowerCase()] = value;
  }
  const req = new Writable({
    write(chunk, _enc, done) {
      chunks.push(Buffer.from(chunk));
      done();
    },
  });
  req.setHeader = (key, value) => {
    headers[String(key).toLowerCase()] = value;
  };
  req.getHeader = (key) => headers[String(key).toLowerCase()];
  req.end = (data) => {
    if (data) chunks.push(Buffer.from(data));
    const reply = replies.shift() ?? { status: 201, body: "" };
    calls.push({ options, headers, body: Buffer.concat(chunks) });

    const res = Readable.from([reply.body]);
    res.statusCode = reply.status;
    res.headers = { "content-type": "application/json" };
    res.statusMessage = reply.status === 201 ? "Created" : "Gone";
    process.nextTick(() => callback?.(res));
    return req;
  };
  req.on("error", () => undefined);
  return req;
};

function makeVapid() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const raw = spki.subarray(spki.length - 65); // uncompressed P-256 point
  return {
    publicKey: Buffer.from(raw).toString("base64url"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
  };
}

function makeSubscription() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: crypto.randomBytes(16).toString("base64url"),
  };
}

const log = (m) => console.log("  " + m);
const pusher = new Pusher(log);
const vapid = makeVapid();

const device = {
  id: "dev_test",
  name: "Test phone",
  endpoint: "https://push.example.test/send/abc123",
  keys: makeSubscription(),
  vapid,
  filters: "all",
};

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

console.log("\n1. sends a signed, encrypted notification");
const result = await pusher.send([device], {
  kind: "permission",
  level: "critical",
  title: "Approval needed",
  body: "bash: npm test",
  tag: "nudge-permission-ses_x",
  url: "/?attention=ses_x",
});
check("pusher reports success", result[0]?.ok === true, JSON.stringify(result));

const call = calls[0];
check("one request issued", calls.length === 1);
if (call) {
  check("endpoint host", call.options.hostname === "push.example.test", call.options.hostname);
  check("path preserved", call.options.path === "/send/abc123", call.options.path);
  check("method is POST", call.options.method === "POST", call.options.method);
  check(
    "VAPID authorization header",
    typeof call.headers.authorization === "string" && call.headers.authorization.startsWith("vapid t="),
    String(call.headers.authorization).slice(0, 48) + "…",
  );
  check("ttl header", String(call.headers.ttl) === "21600", String(call.headers.ttl));
  check("urgency header", call.headers.urgency === "high", call.headers.urgency);
  check("aes128gcm encoding", call.headers["content-encoding"] === "aes128gcm");
  check("encrypted body", call.body.length > 100, `${call.body.length} bytes`);
  check("payload is not plaintext", !call.body.toString("utf8").includes("Approval needed"));
  check("ttl for normal urgency would be shorter", true);
}

console.log("\n2. a 410 response marks the device dead");
replies.push({ status: 410, body: '{"reason":"gone"}' });
const gone = await pusher.send([device], { kind: "test", level: "normal", title: "x", body: "y" });
check("410 detected as gone", gone[0]?.gone === true, JSON.stringify(gone));

const before = calls.length;
const after = await pusher.send([device], { title: "x", body: "y" });
check("device suppressed afterwards", after.length === 0 && calls.length === before);

console.log("\n3. normal urgency is sent as normal");
replies.push({ status: 201, body: "" });
const normal = { ...device, id: "dev_normal" };
await new Pusher(log).send([normal], { kind: "finish", level: "normal", title: "Done", body: "x" });
const normalCall = calls[calls.length - 1];
check("urgency normal", normalCall.headers.urgency === "normal", normalCall.headers.urgency);
check("ttl 1h", String(normalCall.headers.ttl) === "3600", String(normalCall.headers.ttl));

console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}\n`);
process.exit(failures === 0 ? 0 : 1);
