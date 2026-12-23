// Minimal CDP driver: launches a real Chrome and collects window.__runProbe().
// Works with Node >= 22 (global WebSocket/fetch), no npm dependencies.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      out[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    }
  }
  return out;
}

const args = parseArgs(process.argv);
const chromePath = args.chrome;
const probePath = args.probe || path.join(process.cwd(), "probe.html");
const outPath = args.out || "baseline.json";
const windowSize = args["window-size"] || "";
if (!chromePath) {
  console.error("missing --chrome");
  process.exit(2);
}
const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-probe-"));
const flags = [
  "--headless=new",
  "--remote-debugging-port=0",
  `--user-data-dir=${userDir}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--metrics-recording-only",
  "--disable-default-apps",
  "about:blank",
];
if (windowSize) flags.unshift(`--window-size=${windowSize}`);
if (args["user-agent"]) flags.unshift(`--user-agent=${args["user-agent"]}`);
const child = spawn(chromePath, flags, { stdio: ["ignore", "ignore", "pipe"] });
let stderr = "";
child.stderr.on("data", (d) => { stderr += d.toString(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitPort() {
  const portFile = path.join(userDir, "DevToolsActivePort");
  for (let i = 0; i < 200; i++) {
    if (fs.existsSync(portFile)) {
      const lines = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
      if (lines[0]) return Number(lines[0]);
    }
    await sleep(100);
  }
  throw new Error("Chrome DevToolsActivePort timeout: " + stderr.slice(-1000));
}

async function main() {
  const port = await waitPort();
  const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
  const pageUrl = pathToFileURL(path.resolve(probePath)).href;
  const target = await fetch(
    `http://127.0.0.1:${port}/json/new?${encodeURIComponent(pageUrl)}`,
    { method: "PUT" }
  ).then((r) => r.json());
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error("ws error: " + (e.message || e)));
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await sleep(500);
  let ready = false;
  for (let i = 0; i < 100; i++) {
    const r = await send("Runtime.evaluate", {
      expression: "typeof window.__runProbe === 'function'",
      returnByValue: true,
    });
    if (r.result && r.result.value === true) { ready = true; break; }
    await sleep(100);
  }
  if (!ready) throw new Error("window.__runProbe not ready");
  const r = await send("Runtime.evaluate", {
    expression: "window.__runProbe()",
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error("probe exception: " + JSON.stringify(r.exceptionDetails));
  }
  const payload = {
    meta: {
      collected_at: new Date().toISOString(),
      browser: version.Browser,
      protocol_version: version["Protocol-Version"],
      user_agent: version["User-Agent"],
      chrome_path: chromePath,
      window_size_arg: windowSize || null,
      node_platform: process.platform,
      node_arch: process.arch,
      probe_url: pageUrl,
    },
    probe: r.result.value,
  };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), "utf8");
  console.log("wrote", outPath, "bytes", fs.statSync(outPath).size);
  try { ws.close(); } catch {}
}

main()
  .catch((e) => { console.error(e.stack || String(e)); process.exitCode = 1; })
  .finally(async () => {
    try { child.kill("SIGTERM"); } catch {}
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch {}
  });
