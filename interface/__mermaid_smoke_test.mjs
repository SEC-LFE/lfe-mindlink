// Issue #48 Mermaid smoke test: ```mermaid fenced blocks render as SVG in the
// reader (full panel only — excerpts stay raw).
//
// Drives the real interface in headless Chromium (raw CDP, no npm deps):
//   1. serve interface/ with a stub engine API — one note whose body contains
//      a ```mermaid flowchart (and a plain ``` code block to prove only
//      mermaid is transformed)
//   2. open the note in the reader (explorer click)
//      -> assert #readerBody contains an SVG from the mermaid renderer
//      -> assert the plain ``` block is untouched (still a <pre>)
//   3. with mermaid.min.js blocked -> assert raw fenced source text remains
//      (fallback) and the page still boots
//
// Run:  node interface/__mermaid_smoke_test.mjs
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

const NOTE_PATH = "Diagrams.md";
const NOTE_CONTENT = [
  "---",
  "title: Diagrams",
  "tags: [diagram]",
  "group: public",
  "---",
  "# Diagrams",
  "",
  "A flowchart:",
  "",
  "```mermaid",
  "flowchart LR",
  "  A[Start] --> B{Decision}",
  "  B -->|yes| C[Approved]",
  "  B -->|no| D[Rejected]",
  "```",
  "",
  "And plain code that must stay code:",
  "",
  "```",
  "const x = 1;",
  "```",
  "",
].join("\n");

function makeGraph() {
  return {
    notes: [{
      path: NOTE_PATH,
      title: "Diagrams",
      tags: ["diagram"],
      group: "public",
      pinned: 0,
      status: "active",
    }],
    links: [],
    pending: [],
    groups: { groups: { public: [] }, rules: {} },
    counts: { notes: 1, links: 0, pending: 0 },
    folders: [],
    hiddenFolders: [],
    revealedFolders: [],
  };
}

function startServer({ blockMermaid = false } = {}) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const json = (code, data) => {
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === "/api/graph") return json(200, makeGraph());
      if (url.pathname === "/api/approvals") return json(200, []);
      if (url.pathname === "/api/unlinked") return json(200, { items: [] });
      if (url.pathname === "/api/settings") return json(200, { provider: "mock", vault: "test", hiddenFolders: [], revealedFolders: [] });
      if (url.pathname === "/api/vault") return json(200, { path: "/vault" });
      if (url.pathname === "/api/note") return json(200, { path: NOTE_PATH, content: NOTE_CONTENT });
      if (url.pathname === "/api/events") { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.end(); return; }
      if (url.pathname.startsWith("/api/")) return json(404, { error: `No route: ${url.pathname}` });
      if (blockMermaid && url.pathname.includes("mermaid.min.js")) return json(404, { error: "mermaid blocked" });
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const abs = join(INTERFACE_DIR, rel);
      if (req.method === "GET" && existsSync(abs) && abs.startsWith(INTERFACE_DIR)) {
        res.writeHead(200, { "Content-Type": MIME[extname(abs)] ?? "application/octet-stream" });
        return res.end(readFileSync(abs));
      }
      json(404, { error: `No route: ${url.pathname}` });
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function findChrome() {
  const base = join(homedir(), ".cache/ms-playwright");
  const hits = globSync("*/chrome-headless-shell-linux64/chrome-headless-shell", { cwd: base });
  assert.ok(hits.length, `no cached chrome-headless-shell under ${base}`);
  return join(base, hits[hits.length - 1]);
}

function launchChrome(bin) {
  return new Promise((resolve, reject) => {
    const port = 8422 + Math.floor(Math.random() * 1000);
    const proc = spawn(bin, [
      "--headless", "--no-sandbox", "--disable-gpu",
      `--remote-debugging-port=${port}`,
      "--user-data-dir=" + join(homedir(), ".tmp-mermaid-smoke-profile"),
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

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static connect(url) { return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.onopen = () => res(new CDP(ws));
    ws.onerror = (e) => rej(new Error("cdp connect failed"));
  }); }
  listen() {
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(m.error.message));
        else resolve(m.result);
      }
    };
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function evalJs(cdp, expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("page eval failed: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}

async function openPage(server, chromeBin) {
  const base = `http://127.0.0.1:${server.address().port}`;
  const { proc, port } = await launchChrome(chromeBin);
  const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
  const page = targets.find((t) => t.type === "page");
  assert.ok(page, "chrome page target");
  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  cdp.listen();
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Page.navigate", { url: base + "/" });
  await new Promise((r) => setTimeout(r, 4000));
  return { cdp, proc, base };
}

async function waitForMermaid(cdp, selector, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const n = await evalJs(cdp, `document.querySelectorAll('${selector} .mermaid svg').length`);
    if (n > 0) return n;
    await new Promise((r) => setTimeout(r, 250));
  }
  return 0;
}

const chromeBin = findChrome();

// ---------------------------------------------------------------- phase 1: render
{
  const server = await startServer();
  const { cdp, proc } = await openPage(server, chromeBin);
  try {
    await evalJs(cdp, `(() => {
      const row = [...document.querySelectorAll('.tree-row.note')].find((r) => r.dataset.path === ${JSON.stringify(NOTE_PATH)});
      if (row) row.click();
    })()`);
    const svgCount = await waitForMermaid(cdp, "#readerBody");
    assert.ok(svgCount >= 1, `reader rendered mermaid SVG (got ${svgCount})`);

    // The SVG must actually be a mermaid render (has node/edge markers), not
    // an empty placeholder.
    const svgDetail = await evalJs(cdp, `(() => {
      const svg = document.querySelector('#readerBody .mermaid svg');
      return {
        hasNodes: svg?.querySelectorAll('.node').length || 0,
        textLen: svg?.textContent.length || 0,
      };
    })()`);
    assert.ok(svgDetail.hasNodes >= 4, `mermaid SVG drew nodes (${svgDetail.hasNodes})`);
    assert.ok(svgDetail.textLen > 50, `mermaid SVG has label text (${svgDetail.textLen} chars)`);

    // Plain ``` block untouched.
    const plain = await evalJs(cdp, `(() => {
      const pres = [...document.querySelectorAll('#readerBody pre')];
      const plain = pres.find((p) => p.textContent.includes('const x = 1'));
      return plain ? { tag: plain.tagName, isMermaid: !!plain.closest('.mermaid') } : null;
    })()`);
    assert.ok(plain && plain.tag === "PRE" && !plain.isMermaid, "plain ``` block stays raw code");

    console.log("ISSUE #48: mermaid fenced block renders SVG in reader; plain code untouched — PASS");
    cdp.close();
  } finally {
    proc.kill("SIGKILL");
    if (server.listening) await new Promise((res) => server.close(res));
  }
}

// ---------------------------------------------------------------- phase 2: fallback
{
  const server = await startServer({ blockMermaid: true });
  const { cdp, proc } = await openPage(server, chromeBin);
  try {
    await evalJs(cdp, `(() => {
      const row = [...document.querySelectorAll('.tree-row.note')].find((r) => r.dataset.path === ${JSON.stringify(NOTE_PATH)});
      if (row) row.click();
    })()`);
    await new Promise((r) => setTimeout(r, 2500));
    const raw = await evalJs(cdp, `(() => ({
      svgCount: document.querySelectorAll('#readerBody .mermaid svg').length,
      hasRawFence: document.querySelector('#readerBody')?.textContent.includes('flowchart LR'),
      title: document.title,
    }))()`);
    assert.equal(raw.svgCount, 0, "no SVG when mermaid blocked");
    assert.ok(raw.hasRawFence, "raw mermaid source preserved when bundle blocked");
    assert.equal(raw.title, "LFE Mindlink", "page boots with mermaid blocked");

    console.log("ISSUE #48: raw fenced source fallback when Mermaid fails to load — PASS");
    cdp.close();
  } finally {
    proc.kill("SIGKILL");
    if (server.listening) await new Promise((res) => server.close(res));
  }
}

console.log("ALL MERMAID SMOKE PHASES PASSED");
