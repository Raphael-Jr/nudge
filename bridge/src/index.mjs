#!/usr/bin/env node
/**
 * nudge-bridge
 *
 * Runs on the machine that hosts OpenCode. It watches the server event stream
 * and sends Web Push notifications to devices paired from the PWA. No inbound
 * port, no cloud relay: only outbound HTTPS to the browser push services.
 *
 *   node src/index.mjs             run forever
 *   node src/index.mjs --status    print state and exit
 *   node src/index.mjs --discover  print the discovered server URL and exit
 *   node src/index.mjs --test      send a test push to every paired device
 */

import { discover, readPassword } from "./discover.mjs";
import { OpenCodeHttp, WATCH } from "./opencode.mjs";
import { Pusher } from "./push.mjs";
import { Rules } from "./rules.mjs";

const args = new Set(process.argv.slice(2));
const verbose = args.has("--verbose") || args.has("-v");
const once = args.has("--status");
const discoverOnly = args.has("--discover");
const testOnly = args.has("--test");

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (msg) => console.log(`${stamp()}  ${msg}`);
const debug = verbose ? log : () => {};

function printStatus(rules, api, info) {
  const now = Date.now();
  const running = [];
  const idle = [];
  for (const s of rules.sessions.values()) {
    if (s.parentID) continue;
    if (rules.isRunning(s)) running.push(s);
    else idle.push(s);
  }
  idle.sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0));

  console.log(`\nOpenCode ${info.version} · ${api.url}`);
  console.log(`devices: ${[...rules.devices.values()].map((d) => d.name).join(", ") || "none paired"}`);
  console.log(`pending: ${rules.pending.size}`);

  if (running.length) {
    console.log("\nRUNNING");
    for (const s of running) {
      const elapsed = s.time?.busy ? Math.round((now - s.time.busy) / 1000) : 0;
      console.log(`  ${String(elapsed).padStart(5)}s  ${s.title ?? "(untitled)"}  ·  ${rules.project(s)}`);
    }
  }
  if (idle.length) {
    console.log("\nRECENT");
    for (const s of idle.slice(0, 8)) {
      const unseen = (s.time?.idle ?? 0) > (s.time?.viewed ?? 0);
      console.log(
        `  ${unseen ? "●" : " "} ${new Date(s.time?.updated ?? Date.now()).toLocaleTimeString()}  ${s.title ?? "(untitled)"}${s.outcome === "failed" ? "  [failed]" : ""}`,
      );
    }
  }
  for (const item of rules.pending.values()) {
    console.log(`\nNEEDS YOU  [${item.kind}] ${item.sessionTitle} · ${item.line} · sent ${item.sends}×`);
  }
  console.log("");
}

async function main() {
  const password = readPassword();
  const { url, info } = await discover({ password, log });
  const api = new OpenCodeHttp({ url, password });
  const pusher = new Pusher(log);
  const rules = new Rules({ api, pusher, log });

  // The --test command sends its own push; suppress the automatic one that
  // bootstrap would fire when it sees the last testAt from the app.
  if (testOnly) rules.seenTestAt = Number.MAX_SAFE_INTEGER;

  await rules.bootstrap();
  await rules.reconcile();

  if (discoverOnly) {
    console.log(JSON.stringify({ url, version: info.version }, null, 2));
    return;
  }
  if (once) {
    printStatus(rules, api, info);
    return;
  }
  if (testOnly) {
    if (!rules.devices.size) {
      console.error("No paired devices. Open the PWA → Settings → Enable notifications first.");
      process.exit(1);
    }
    await rules.sendTest();
    return;
  }

  let stopping = false;
  const ticker = setInterval(() => void rules.tick().catch((e) => log(`tick: ${e.message}`)), 10_000);
  const poller = setInterval(
    () => void rules.pollFinishes().catch((e) => log(`poll: ${e.message}`)),
    3_000,
  );
  const syncer = setInterval(() => void rules.syncMetadata(), 60_000);

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  function shutdown() {
    stopping = true;
    clearInterval(ticker);
    clearInterval(poller);
    clearInterval(syncer);
    log("stopping");
    setTimeout(() => process.exit(0), 50).unref();
  }

  let attempt = 0;
  while (!stopping) {
    const controller = new AbortController();
    try {
      log(`listening on ${url}/api/event`);
      attempt = 0;
      for await (const event of api.events(WATCH, controller.signal)) {
        debug(`event ${event.type}`);
        if (event.type === "server.connected") {
          await rules.bootstrap();
          await rules.reconcile();
          continue;
        }
        await rules.onEvent(event);
      }
    } catch (e) {
      if (stopping) break;
      attempt = Math.min(attempt + 1, 8);
      log(`stream dropped (${e.message}) — reconnecting in ${attempt * 2}s`);
    }
    if (stopping) break;
    await new Promise((r) => setTimeout(r, attempt * 2_000));
    // Events during the gap are lost: rebuild from the REST state.
    await rules.reconcile();
  }
}

main().catch((e) => {
  console.error(`\n${e.message}\n`);
  process.exit(1);
});
