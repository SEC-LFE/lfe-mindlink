// Issue #55 KaTeX smoke test: LaTeX in note bodies renders as math in the
// reader and the graph note card.
//
// Drives the real interface in headless Chromium (raw CDP, no npm deps):
//   1. serve interface/ with a stub engine API — one note whose body
//      contains $$...$$ display and $...$ inline math
//   2. open the note in the reader (explorer click) -> assert .katex elements
//   3. open the graph note card (label click)      -> assert .katex elements
//   4. with KaTeX JS blocked -> assert raw $...$ source text remains (fallback)
//
// Run:  node interface/__katex_smoke_test.mjs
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

const NOTE_PATH = "Physics.md";
const NOTE_CONTENT = [
  "---",
  "title: Physics",
  "tags: [physics]",
  "group: public",
  "---",
  "# Physics",
  "",
  "Inline math $E = mc^2$ is the mass–energy equivalence.",
  "",
  "Display math:",
  "",
  "$$\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}$$",
  "",
  "And a normal paragraph without math.",
  "",
].join("\n");

function makeGraph() {
  return {
    notes: [{
      path: NOTE_PATH,
      title: "Physics",
      tags: ["physics"],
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

function startServer({ blockKatex = false } = {}) {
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
      if (blockKatex && url.pathname.includes("katex.min.js")) return json(404, { error: "katex blocked" });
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
    const port = 8222 + Math.floor(Math.random() * 1000);
    const proc = spawn(bin, [
      "--headless", "--no-sandbox", "--disable-gpu",
      `--remote-debugging-port=${port}`,
      "--user-data-dir=" + join(homedir(), ".tmp-katex-smoke-profile"),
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

async function waitForKatex(cdp, selector, timeoutMs = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const n = await evalJs(cdp, `document.querySelectorAll('${selector} .katex, ${selector} [class*="katex"]').length`);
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
    // Open the note via the explorer tree (reader path).
    await evalJs(cdp, `(() => {
      const row = [...document.querySelectorAll('.tree-row.note')].find((r) => r.dataset.path === ${JSON.stringify(NOTE_PATH)});
      if (row) row.click();
    })()`);
    const readerKatex = await waitForKatex(cdp, "#readerBody");
    assert.ok(readerKatex >= 2, `reader rendered math (got ${readerKatex} .katex elements)`);
    const inlineText = await evalJs(cdp, `(() => {
      const el = [...document.querySelectorAll('#readerBody .katex')].find((k) => k.closest('p') && !k.closest('.katex-display'));
      return el ? el.textContent : null;
    })()`);
    assert.ok(inlineText && inlineText.includes("E"), `inline math rendered (${inlineText})`);
    const displayCount = await evalJs(cdp, `document.querySelectorAll('#readerBody .katex-display').length`);
    assert.ok(displayCount >= 1, `display math rendered (${displayCount})`);

    // Note card (graph label click path).
    await evalJs(cdp, `(() => {
      const b = [...document.querySelectorAll('#cloudLabels .cnode')].find((x) => x.dataset.id === ${JSON.stringify(NOTE_PATH)});
      if (b) b.click();
    })()`);
    const cardKatex = await waitForKatex(cdp, "#noteCard");
    assert.ok(cardKatex >= 2, `note card rendered math (got ${cardKatex} .katex elements)`);

    console.log("ISSUE #55: KaTeX renders inline + display math in reader and note card — PASS");
    cdp.close();
  } finally {
    proc.kill("SIGKILL");
    if (server.listening) await new Promise((res) => server.close(res));
  }
}

// ---------------------------------------------------------------- phase 2: fallback
{
  const server = await startServer({ blockKatex: true });
  const { cdp, proc } = await openPage(server, chromeBin);
  try {
    await evalJs(cdp, `(() => {
      const row = [...document.querySelectorAll('.tree-row.note')].find((r) => r.dataset.path === ${JSON.stringify(NOTE_PATH)});
      if (row) row.click();
    })()`);
    await new Promise((r) => setTimeout(r, 2500));
    const raw = await evalJs(cdp, `(() => ({
      katexCount: document.querySelectorAll('#readerBody .katex').length,
      hasRawDollar: document.querySelector('#readerBody')?.textContent.includes('$$\\\\int'),
      hasRawInline: document.querySelector('#readerBody')?.textContent.includes('$E = mc^2$'),
      title: document.title,
    }))()`);
    assert.equal(raw.katexCount, 0, "no .katex when KaTeX blocked");
    assert.ok(raw.hasRawDollar, "raw $$ display source preserved");
    assert.ok(raw.hasRawInline, "raw $ inline source preserved");
    assert.equal(raw.title, "LFE Mindlink", "page still boots normally");

    console.log("ISSUE #55: raw $...$ fallback preserved when KaTeX fails to load — PASS");
    cdp.close();
  } finally {
    proc.kill("SIGKILL");
    if (server.listening) await new Promise((res) => server.close(res));
  }
}
