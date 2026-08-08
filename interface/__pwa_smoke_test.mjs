// Issue #54 PWA smoke test: the cached shell loads with the engine stopped.
//
// Drives the real interface in headless Chromium (Playwright's cached
// chrome-headless-shell, no npm deps — raw CDP over the native WebSocket):
//   1. serve interface/ on an ephemeral port, load the page, wait for the
//      service worker to install + precache the shell
//   2. stop the server (engine down)
//   3. reload -> assert the CACHED shell renders (not a blank page) and the
//      offline banner appears once the 3-failure refresh threshold is hit
//
// Run:  node interface/__pwa_smoke_test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, extname, resolve, dirname } from "node:path";
import { globSync } from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const INTERFACE_DIR = resolve(__dirname);
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png",
};

// ---------------------------------------------------------------- static server
function startServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname.startsWith("/api/")) {
        res.writeHead(503, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "engine offline" }));
      }
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const abs = join(INTERFACE_DIR, rel);
      if (req.method === "GET" && existsSync(abs) && abs.startsWith(INTERFACE_DIR)) {
        res.writeHead(200, { "Content-Type": MIME[extname(abs)] ?? "application/octet-stream" });
        return res.end(readFileSync(abs));
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `No route: ${url.pathname}` }));
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

// ---------------------------------------------------------------- headless chrome
function findChrome() {
  const base = join(homedir(), ".cache/ms-playwright");
  const hits = globSync("*/chrome-headless-shell-linux64/chrome-headless-shell", { cwd: base });
  assert.ok(hits.length, `no cached chrome-headless-shell under ${base}`);
  return join(base, hits[hits.length - 1]);
}

function launchChrome(bin) {
  return new Promise((resolve, reject) => {
    const port = 9222 + Math.floor(Math.random() * 1000);
    const proc = spawn(bin, [
      "--headless", "--no-sandbox", "--disable-gpu",
      `--remote-debugging-port=${port}`,
      "--user-data-dir=" + join(homedir(), ".tmp-pwa-smoke-profile"),
      "about:blank",
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let buf = "";
    proc.stderr.on("data", (d) => {
      buf += d;
      if (buf.includes("DevTools listening")) resolve({ proc, port });
    });
    proc.on("exit", (code) => reject(new Error(`chrome exited early (${code}): ${buf.slice(0, 300)}`)));
    setTimeout(() => reject(new Error("chrome launch timeout")), 10000);
  });
}

// ---------------------------------------------------------------- tiny CDP client
class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    return new CDP(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  listen() {
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      }
    };
  }
  close() { this.ws.close(); }
}

async function evalJs(cdp, expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("page eval failed: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

// ---------------------------------------------------------------- the test
const chromeBin = findChrome();
const server = await startServer();
const base = `http://127.0.0.1:${server.address().port}`;
const { proc, port } = await launchChrome(chromeBin);

try {
  // Page target for our origin.
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const page = targets.find((t) => t.type === "page");
  assert.ok(page, "chrome page target");
  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  cdp.listen();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  // --- phase 1: engine "up" — load, register SW, precache shell
  await cdp.send("Page.navigate", { url: base + "/" });
  await new Promise((r) => setTimeout(r, 4000));
  const boot = await evalJs(cdp, `(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const keys = await caches.keys();
    let cached = [];
    if (keys.length) {
      const c = await caches.open(keys[0]);
      const ck = await c.keys();
      cached = ck.map(x => new URL(x.url).pathname).sort();
    }
    return { title: document.title, hasApp: !!document.querySelector('.app'),
             controller: !!navigator.serviceWorker.controller, active: reg?.active?.state,
             caches: keys, cached };
  })()`);
  assert.equal(boot.title, "LFE Mindlink", "boot: page title");
  assert.equal(boot.hasApp, true, "boot: .app shell rendered");
  assert.equal(boot.active, "activated", "boot: SW activated");
  assert.ok(boot.caches.includes("mindlink-v3"), `boot: versioned cache present (${boot.caches})`);
  for (const need of ["/index.html", "/mindlink-ui.js", "/app.js", "/manifest.json", "/icons/icon-192.png", "/lib/katex/katex.min.js", "/lib/katex/katex.min.css", "/lib/mermaid/mermaid.min.js"]) {
    assert.ok(boot.cached.includes(need), `boot: precached ${need}`);
  }

  // --- phase 2: engine "down" — stop the server, reload, cached shell must render
  await new Promise((res) => server.close(res));
  await cdp.send("Page.navigate", { url: base + "/" });
  await new Promise((r) => setTimeout(r, 6000));
  const offline = await evalJs(cdp, `(() => ({
    title: document.title,
    hasApp: !!document.querySelector('.app'),
    bodyLen: document.body ? document.body.innerHTML.length : -1,
  }))()`);
  assert.equal(offline.title, "LFE Mindlink", "offline: cached shell title (not blank)");
  assert.equal(offline.hasApp, true, "offline: cached .app shell rendered");
  assert.ok(offline.bodyLen > 50000, `offline: full shell body (${offline.bodyLen} chars)`);

  // --- phase 3: 3-failure threshold -> offline banner
  await new Promise((r) => setTimeout(r, 35000));
  const banner = await evalJs(cdp, `(() => ({
    on: document.getElementById('offlineBanner')?.classList.contains('on'),
    syncText: document.getElementById('syncText')?.textContent,
  }))()`);
  assert.equal(banner.on, true, "offline: banner shown after 3 failed refreshes");
  assert.equal(banner.syncText, "engine offline", "offline: status text");

  cdp.close();
  console.log("ISSUE #54: cached PWA shell loads with the engine stopped — PASS");
} finally {
  proc.kill("SIGKILL");
  if (server.listening) await new Promise((res) => server.close(res));
}
