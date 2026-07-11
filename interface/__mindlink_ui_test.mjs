// Issue #9 behavioral/parity test for the shared mindlink-ui module.
// Run:  node interface/__mindlink_ui_test.mjs
//
// Guards that mindlink-ui.js reproduces the EXACT 2D/3D force simulations and
// the markdown/wikilink/visibility logic that used to live in classic.html and
// index.html, so extracting them into one module did not change graph
// positions or rendered notes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load the shared module into a fake `window` (it's a plain browser script).
const win = {};
const code = readFileSync(path.join(__dirname, "mindlink-ui.js"), "utf-8");
new Function("window", code)(win);
const UI = win.MindlinkUI;
assert.ok(UI, "MindlinkUI global is attached");

// ---- reference implementations copied verbatim from the pre-refactor files ----
function refHash01(str, salt) {
  let h = 2166136261 ^ salt;
  for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 100000) / 100000;
}
function refSeedPos(id) {
  const u = refHash01(id, 1) * 2 - 1, t = refHash01(id, 2) * Math.PI * 2, r = 150 + refHash01(id, 3) * 110;
  const s = Math.sqrt(1 - u * u);
  return { x: r * s * Math.cos(t), y: r * u * 0.8, z: r * s * Math.sin(t) };
}
function refLayout3d(nodes, edges, positions) {
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const pos = nodes.map((n) => {
    const prev = positions.get(n.id);
    return prev && "z" in prev ? { ...prev } : refSeedPos(n.id);
  });
  const N = nodes.length, K = 120;
  const settled = nodes.every((n) => positions.has(n.id) && "z" in positions.get(n.id));
  const ITERS = Math.max(12, Math.round((settled ? 30 : 200) * Math.min(1, 250 / Math.max(N, 1))));
  for (let it = 0; it < ITERS; it++) {
    const f = pos.map(() => ({ x: 0, y: 0, z: 0 }));
    for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
      let dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y, dz = pos[i].z - pos[j].z;
      const d = Math.hypot(dx, dy, dz) || 1;
      const rep = ((K * K) / (d * d)) * 2.2;
      dx /= d; dy /= d; dz /= d;
      f[i].x += dx * rep; f[i].y += dy * rep; f[i].z += dz * rep;
      f[j].x -= dx * rep; f[j].y -= dy * rep; f[j].z -= dz * rep;
    }
    for (const e of edges) {
      const a = idx.get(e.a), b = idx.get(e.b);
      if (a === undefined || b === undefined) continue;
      const dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y, dz = pos[b].z - pos[a].z;
      const d = Math.hypot(dx, dy, dz) || 1;
      const att = (d - K) * 0.016 * K * 0.08;
      f[a].x += dx / d * att; f[a].y += dy / d * att; f[a].z += dz / d * att;
      f[b].x -= dx / d * att; f[b].y -= dy / d * att; f[b].z -= dz / d * att;
    }
    const cool = 1 - it / ITERS;
    const cl = (v) => Math.max(-9, Math.min(9, v));
    for (let i = 0; i < N; i++) {
      f[i].x -= pos[i].x * 0.005; f[i].y -= pos[i].y * 0.008; f[i].z -= pos[i].z * 0.005;
      pos[i].x += cl(f[i].x) * cool; pos[i].y += cl(f[i].y) * cool; pos[i].z += cl(f[i].z) * cool;
    }
  }
  nodes.forEach((n, i) => positions.set(n.id, pos[i]));
}
function refLayout(nodes, edges, positions, W = 900, H = 600) {
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const pos = nodes.map((n, i) => {
    const prev = positions.get(n.id);
    const angle = (i / nodes.length) * Math.PI * 2;
    return prev ? { ...prev } : { x: W / 2 + Math.cos(angle) * 180, y: H / 2 + Math.sin(angle) * 140 };
  });
  const K = 130;
  const settled = nodes.every((n) => positions.has(n.id));
  const ITERS = settled ? 40 : 250;
  for (let iter = 0; iter < ITERS; iter++) {
    const f = pos.map(() => ({ x: 0, y: 0 }));
    for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
      let dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y;
      let d = Math.hypot(dx, dy) || 1;
      const rep = ((K * K) / d / d) * 1.6;
      f[i].x += dx / d * rep; f[i].y += dy / d * rep;
      f[j].x -= dx / d * rep; f[j].y -= dy / d * rep;
    }
    for (const e of edges) {
      const a = idx.get(e.a), b = idx.get(e.b);
      if (a === undefined || b === undefined) continue;
      let dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y;
      let d = Math.hypot(dx, dy) || 1;
      const att = (d - K) * 0.02;
      f[a].x += dx / d * att * K * 0.08; f[a].y += dy / d * att * K * 0.08;
      f[b].x -= dx / d * att * K * 0.08; f[b].y -= dy / d * att * K * 0.08;
    }
    const cool = 1 - iter / ITERS;
    for (let i = 0; i < pos.length; i++) {
      f[i].x += (W / 2 - pos[i].x) * 0.004;
      f[i].y += (H / 2 - pos[i].y) * 0.004;
      pos[i].x += Math.max(-8, Math.min(8, f[i].x)) * cool;
      pos[i].y += Math.max(-8, Math.min(8, f[i].y)) * cool;
    }
  }
  nodes.forEach((n, i) => positions.set(n.id, pos[i]));
  return pos;
}

// A small deterministic graph.
const nodes = [
  { id: "AI/a.md", path: "AI/a.md", title: "A" },
  { id: "AI/b.md", path: "AI/b.md", title: "B" },
  { id: "Projects/p.md", path: "Projects/p.md", title: "P" },
  { id: "Index/index.md", path: "Index/index.md", title: "Index" },
];
const edges = [
  { a: "AI/a.md", b: "AI/b.md" },
  { a: "AI/a.md", b: "Projects/p.md" },
  { a: "Projects/p.md", b: "Index/index.md" },
];

// --- 3D parity (fresh layout, no previous positions) ---
{
  const refPos = new Map();
  refLayout3d(nodes, edges, refPos);
  const sharedPos = UI.forceLayout(nodes, edges, { dim: 3, positions: new Map() });
  const refArr = nodes.map((n) => refPos.get(n.id));
  assert.deepEqual(sharedPos, refArr, "3D forceLayout matches reference layout3d (fresh)");
}
// --- 2D parity (fresh layout) ---
{
  const refPos = new Map();
  const refArr = refLayout(nodes, edges, refPos, 900, 600);
  const sharedPos = UI.forceLayout(nodes, edges, { dim: 2, positions: new Map(), W: 900, H: 600 });
  assert.deepEqual(sharedPos, refArr, "2D forceLayout matches reference layout (fresh)");
}
// --- stability across re-layout (previous positions preserved) ---
// A second pass re-runs the anneal (settled -> fewer iters) and nudges
// positions, so it does NOT reproduce the first pass exactly — that is the
// ORIGINAL behaviour too. The parity guarantee is that the shared module
// matches the reference on every pass, which we re-check here.
{
  const sharedPos1 = UI.forceLayout(nodes, edges, { dim: 3, positions: new Map() });
  const refPos = new Map(sharedPos1.map((p, i) => [nodes[i].id, p]));
  refLayout3d(nodes, edges, refPos);
  const sharedPos2 = UI.forceLayout(nodes, edges, {
    dim: 3,
    positions: new Map(sharedPos1.map((p, i) => [nodes[i].id, p])),
  });
  const refArr = nodes.map((n) => refPos.get(n.id));
  assert.deepEqual(sharedPos2, refArr, "3D second-pass matches reference layout3d (settled reparam)");
}

// --- mdToHtml parity (identical renderer) ---
{
  const md = "# Title\n\nSome **bold** and `code` and a [[AI/a]] link.\n\n- one\n- two\n\n```\nsecret\n```\n";
  // Re-implement the exact original inline (same as in the module) to compare.
  function refMd(raw) {
    const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    let body = raw;
    const fm = raw.match(/^---\n[\s\S]*?\n---\n?/);
    if (fm) body = raw.slice(fm[0].length);
    let html = "", inList = false, inCode = false;
    for (const line of esc(body).split("\n")) {
      if (line.startsWith("```")) {
        if (inList) { html += "</ul>"; inList = false; }
        inCode = !inCode;
        html += inCode ? "<pre>" : "</pre>";
        continue;
      }
      if (inCode) { html += line + "\n"; continue; }
      let l = line
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
        .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g,
          (_, t, alias) => `<span class="wl" role="link" tabindex="0" data-target="${t.trim().replace(/"/g, "&quot;")}">${alias ?? t.trim()}</span>`);
      if (/^- /.test(l)) {
        if (!inList) { html += "<ul>"; inList = true; }
        html += `<li>${l.slice(2)}</li>`;
        continue;
      }
      if (inList) { html += "</ul>"; inList = false; }
      if (/^### /.test(l)) html += `<h3>${l.slice(4)}</h3>`;
      else if (/^## /.test(l)) html += `<h2>${l.slice(3)}</h2>`;
      else if (/^# /.test(l)) html += `<h1>${l.slice(2)}</h1>`;
      else if (l.trim() !== "") html += `<p>${l}</p>`;
    }
    if (inList) html += "</ul>";
    if (inCode) html += "</pre>";
    return html;
  }
  assert.equal(UI.mdToHtml(md), refMd(md), "mdToHtml matches the original renderer byte-for-byte");
}

// --- resolveWikilink parity ---
{
  const notes = [
    { path: "AI/a.md" }, { path: "AI/b.md" }, { path: "Projects/Note.md" },
  ];
  assert.equal(UI.resolveWikilink("AI/a", notes), "AI/a.md", "resolves by basename");
  assert.equal(UI.resolveWikilink("Projects/Note.md", notes), "Projects/Note.md", "resolves by exact path");
  assert.equal(UI.resolveWikilink("b", notes), "AI/b.md", "resolves bare basename");
  assert.equal(UI.resolveWikilink("nope", notes), null, "missing target -> null");
}

// --- noteLabel: title-first (index) vs basename (classic) ---
{
  const n = { path: "AI/a.md", title: "Alpha" };
  assert.equal(UI.noteLabel(n, true), "Alpha", "title-first returns title");
  assert.equal(UI.noteLabel(n, false), "a", "basename mode returns basename");
  const idx = { path: "AI/index.md", title: "AI" };
  assert.equal(UI.noteLabel(idx, true), "AI", "index note reads as its folder");
  const idxNoTitle = { path: "AI/index.md", title: undefined };
  assert.equal(UI.noteLabel(idxNoTitle, true), "AI", "index note falls back to parent folder");
}

// --- hidden-group visibility parity ---
{
  const rawGraph = {
    notes: [
      { path: "AI/a.md", group: "public" },
      { path: "Secret/x.md", group: "private" },
      { path: "Hidden/y.md", group: "public" },
    ],
    links: [
      { source: "AI/a.md", target: "Secret/x.md" },
      { source: "AI/a.md", target: "Hidden/y.md" },
    ],
    groups: { groups: { public: ["public"], private: ["hidden"] } },
    hiddenFolders: ["Hidden"],
    counts: { notes: 3, links: 2 },
  };
  // shown -> untouched
  assert.equal(UI.applyVisibility(rawGraph, { showHidden: true }), rawGraph, "showHidden returns raw graph");
  // hidden group + hidden folder both filtered, links trimmed
  const vis = UI.applyVisibility(rawGraph, { showHidden: false, hiddenFolders: ["Hidden"] });
  assert.deepEqual(vis.notes.map((n) => n.path), ["AI/a.md"], "hidden group + folder notes removed");
  assert.deepEqual(vis.links, [], "links touching hidden notes removed");
  assert.equal(vis.counts.notes, 1, "counts.notes reflects visible set");
  // classic scope: group-only (no hidden folders) still filters the group
  const vis2 = UI.applyVisibility(rawGraph, { showHidden: false, hiddenFolders: [] });
  assert.deepEqual(vis2.notes.map((n) => n.path), ["AI/a.md", "Hidden/y.md"], "group-only filter keeps folder-hidden note");
}

console.log("ISSUE #9: mindlink-ui module reproduces the original layout/renderer/visibility byte-for-byte.");
