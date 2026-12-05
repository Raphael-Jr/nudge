/**
 * Discovery: find the running OpenCode server and its password.
 *
 * V2 keeps the password in ~/.config/opencode/service.json and listens on a
 * per-platform default port. The bundled CLI knows the real URL (it may have
 * moved), so we ask it first, then fall back to probing known ports.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const HOME = homedir();
const CONFIG_DIR = join(HOME, ".config", "opencode");

export function readPassword() {
  if (process.env.OPENCODE_PASSWORD) return process.env.OPENCODE_PASSWORD;
  const file = join(CONFIG_DIR, "service.json");
  try {
    return JSON.parse(readFileSync(file, "utf8")).password ?? "";
  } catch {
    return "";
  }
}

function cliCandidates() {
  const out = [];
  if (process.env.OPENCODE_CLI) out.push(process.env.OPENCODE_CLI);

  const desktopRoot = join(process.env.APPDATA ?? "", "ai.opencode.desktop", "cli");
  try {
    const versions = readdirSync(desktopRoot).sort().reverse();
    for (const v of versions) {
      const exe = join(desktopRoot, v, process.platform === "win32" ? "opencode-cli.exe" : "opencode-cli");
      if (existsSync(exe)) out.push(exe);
    }
  } catch {
    /* no desktop install */
  }

  out.push("opencode-cli", "opencode");
  return out;
}

function urlFromCli() {
  for (const bin of cliCandidates()) {
    try {
      const raw = execFileSync(bin, ["api", "get", "/api/info"], {
        timeout: 4_000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      const info = JSON.parse(raw.slice(raw.indexOf("{")));
      if (Array.isArray(info.urls) && info.urls[0]) return info.urls[0];
    } catch {
      /* try the next candidate */
    }
  }
  return undefined;
}

export function candidateUrls() {
  const list = [];
  if (process.env.OPENCODE_URL) list.push(process.env.OPENCODE_URL);
  const cli = urlFromCli();
  if (cli) list.push(cli);
  list.push("http://127.0.0.1:28894", "http://127.0.0.1:49374", "http://127.0.0.1:4096");
  return [...new Set(list.map((u) => u.replace(/\/+$/, "")))];
}

export async function discover({ password = readPassword(), log = () => {} } = {}) {
  if (!password) throw new Error("No OpenCode password found (set OPENCODE_PASSWORD).");
  const errors = [];
  for (const url of candidateUrls()) {
    try {
      const res = await fetch(`${url}/api/info`, {
        headers: { authorization: basic(password) },
        signal: AbortSignal.timeout(2_500),
      });
      if (res.status === 401) {
        errors.push(`${url}: unauthorized (password mismatch)`);
        continue;
      }
      if (!res.ok) {
        errors.push(`${url}: HTTP ${res.status}`);
        continue;
      }
      const info = await res.json();
      log(`discovered ${url} (OpenCode ${info.version})`);
      return { url, password, info };
    } catch (e) {
      errors.push(`${url}: ${e instanceof Error ? e.message : e}`);
    }
  }
  throw new Error(`Could not reach an OpenCode server.\n  ${errors.join("\n  ")}`);
}

export function basic(password) {
  return "Basic " + Buffer.from(`opencode:${password}`, "utf8").toString("base64");
}
