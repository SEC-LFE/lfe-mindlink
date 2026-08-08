// mindlink-ui.js — the shared frontend module (issue #9).
//
// Both interface frontends (index.html — 3D cloud, classic.html — 2D graph)
// previously inlined their own copies of the force-directed layout, the
// markdown/wikilink renderer, the wikilink resolver, and the hidden-group
// visibility filter. This file is the single source of truth for all of that;
// each HTML page loads it via <script src="mindlink-ui.js"></script> before its
// own <script> and delegates. A layout/renderer/wikilink bug is now fixed here,
// once.
//
// Loaded as a plain (non-module) script so it works over HTTP, inside the Tauri
// webview, and when opened directly as a file — no build step. It attaches a
// single global, MindlinkUI.
//
// Visual parity: forceLayout reproduces the EXACT 2D and 3D simulations that
// used to live in classic.html (`layout`) and index.html (`layout3d`) —
// same constants, same seeding — so graph positions are unchanged. See
// interface/__mindlink_ui_test.mjs for the regression guard.
(function () {
  "use strict";

  // ----------------------------------------------------------- hashing / seed
  // Deterministic seed on a jittered sphere so 3D layouts are stable per path
  // (mirrors the former index.html hash01 / seedPos).
  function hash01(str, salt) {
    let h = 2166136261 ^ salt;
    for (const c of str) {
      h ^= c.charCodeAt(0);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 100000) / 100000;
  }

  function seedPos(id) {
    const u = hash01(id, 1) * 2 - 1;
    const t = hash01(id, 2) * Math.PI * 2;
    const r = 150 + hash01(id, 3) * 110;
    const s = Math.sqrt(1 - u * u);
    return { x: r * s * Math.cos(t), y: r * u * 0.8, z: r * s * Math.sin(t) };
  }
  // ----------------------------------------------------------- Barnes-Hut
  // Issue #18 / #26: for large graphs the O(n²) repulsion double-loop
  // dominates layout cost. Below BH_LIMIT we keep the EXACT legacy
  // double-loop (identical constants + Math.hypot arity) so the
  // small-vault visual-parity regression test is untouched; above it we
  // approximate repulsion with a Barnes-Hut tree (O(n log n)) using
  // the same K and 2.2 / 1.6 factors.
  const BH_LIMIT = 200;
  const BH_THETA = 0.8;
  function buildTree(pts, dim) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) for (let d = 0; d < dim; d++) {
      const v = p[dim === 3 ? ["x", "y", "z"][d] : ["x", "y"][d]];
      if (v < lo[d]) lo[d] = v;
      if (v > hi[d]) hi[d] = v;
    }
    return insert({ lo, hi, kids: null, mass: 0, cm: null }, pts, dim);
  }
  function insert(node, pts, dim) {
    if (pts.length === 1) { node.mass = 1; node.cm = { x: pts[0].x, y: pts[0].y, z: pts[0].z ?? 0 }; return node; }
    if (!node.kids) {
      const mid = [0, 1, 2].slice(0, dim).map((d) => (node.lo[d] + node.hi[d]) / 2);
      node.kids = [];
      const buckets = Array.from({ length: 1 << dim }, () => []);
      for (const p of pts) {
        let q = 0;
        for (let d = dim - 1; d >= 0; d--) {
          const v = p[dim === 3 ? ["x", "y", "z"][d] : ["x", "y"][d]];
          if (v >= mid[d]) q |= 1 << (dim - 1 - d);
        }
        buckets[q].push(p);
      }
      for (let q = 0; q < buckets.length; q++) {
        if (!buckets[q].length) continue;
        const child = { lo: [...node.lo], hi: [...node.hi], kids: null, mass: 0, cm: null };
        for (let d = 0; d < dim; d++) {
          if ((q >> (dim - 1 - d)) & 1) child.lo[d] = mid[d]; else child.hi[d] = mid[d];
        }
        node.kids.push(insert(child, buckets[q], dim));
      }
    }
    let m = 0, cx = 0, cy = 0, cz = 0;
    for (const c of node.kids) { m += c.mass; cx += c.cm.x * c.mass; cy += c.cm.y * c.mass; cz += c.cm.z * c.mass; }
    node.mass = m; node.cm = { x: cx / m, y: cy / m, z: cz / m };
    return node;
  }
  function bhForce(node, p, f, K, factor, dim) {
    if (!node || node.mass === 0) return;
    if (!node.kids) {
      const dx = p.x - node.cm.x, dy = p.y - node.cm.y, dz = dim === 3 ? p.z - node.cm.z : 0;
      const d = Math.hypot(dx, dy, dz) || 1;
      const rep = ((K * K) / (d * d)) * factor;
      f.x += (dx / d) * rep; f.y += (dy / d) * rep; if (dim === 3) f.z += (dz / d) * rep;
      return;
    }
    const dx = p.x - node.cm.x, dy = p.y - node.cm.y, dz = dim === 3 ? p.z - node.cm.z : 0;
    const d = Math.hypot(dx, dy, dz) || 1;
    const size = (node.hi[0] - node.lo[0]) || 1;
    if (size / d < BH_THETA) {
      const rep = ((K * K) / (d * d)) * factor * node.mass;
      f.x += (dx / d) * rep; f.y += (dy / d) * rep; if (dim === 3) f.z += (dz / d) * rep;
    } else for (const c of node.kids) bhForce(c, p, f, K, factor, dim);
  }
  function repulsion(pos, f, K, factor, dim, N) {
    if (N <= BH_LIMIT) { // EXACT legacy double-loop (parity-safe, arity-matched)
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          const dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y, dz = dim === 3 ? pos[i].z - pos[j].z : 0;
          const d = dim === 3 ? Math.hypot(dx, dy, dz) : Math.hypot(dx, dy);
          const rep = ((K * K) / (d * d)) * factor;
          const ux = dx / d, uy = dy / d, uz = dim === 3 ? dz / d : 0;
          f[i].x += ux * rep; f[i].y += uy * rep; if (dim === 3) f[i].z += uz * rep;
          f[j].x -= ux * rep; f[j].y -= uy * rep; if (dim === 3) f[j].z -= uz * rep;
        }
      }
      return;
    }
    const pts = pos.map((p, i) => ({ x: p.x, y: p.y, z: p.z ?? 0, i }));
    const tree = buildTree(pts, dim);
    for (let i = 0; i < N; i++) {
      const acc = { x: 0, y: 0, z: 0 };
      bhForce(tree, pos[i], acc, K, factor, dim);
      f[i].x += acc.x; f[i].y += acc.y; if (dim === 3) f[i].z += acc.z;
    }
  }

  // ----------------------------------------------------------- force layout
  // Unified 2D/3D force-directed simulation. `dim` selects the branch that
  // exactly matches the original frontend algorithm (constants preserved).
  //
  //   nodes: [{ id, ... }]
  //   edges: [{ a: sourceId, b: targetId }]
  //   opts.positions: a Map<id, {x,y,z?}> of previous positions (persisted by
  //                   the caller across re-layouts, as state.positions did).
  //   opts.W, opts.H: viewport size for 2D centering (defaults 900x600).
  //
  // Mutates `positions` in place and returns the new position array aligned to
  // `nodes` (so callers can read either).
  function forceLayout(nodes, edges, { dim = 3, positions = new Map(), W = 900, H = 600 } = {}) {
    const idx = new Map(nodes.map((n, i) => [n.id, i]));
    const pos = nodes.map((n) => {
      const prev = positions.get(n.id);
      if (dim === 3) {
        return prev && "z" in prev ? { ...prev } : seedPos(n.id);
      }
      const angle = (idx.get(n.id) / nodes.length) * Math.PI * 2;
      return prev ? { ...prev } : { x: W / 2 + Math.cos(angle) * 180, y: H / 2 + Math.sin(angle) * 140 };
    });

    if (dim === 3) {
      const N = nodes.length;
      const K = 120;
      const settled = nodes.every((n) => positions.has(n.id) && "z" in positions.get(n.id));
      const ITERS = Math.max(12, Math.round((settled ? 30 : 200) * Math.min(1, 250 / Math.max(N, 1))));
      for (let it = 0; it < ITERS; it++) {
        const f = pos.map(() => ({ x: 0, y: 0, z: 0 }));
        // Issue #18 / #26: exact O(n²) for small vaults (parity), Barnes-Hut
        // (O(n log n)) above BH_LIMIT — same K + 2.2 factor either way.
        repulsion(pos, f, K, 2.2, 3, N);
        for (const e of edges) {
          const a = idx.get(e.a), b = idx.get(e.b);
          if (a === undefined || b === undefined) continue;
          const dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y, dz = pos[b].z - pos[a].z;
          const d = Math.hypot(dx, dy, dz) || 1;
          const att = (d - K) * 0.016 * K * 0.08;
          f[a].x += (dx / d) * att; f[a].y += (dy / d) * att; f[a].z += (dz / d) * att;
          f[b].x -= (dx / d) * att; f[b].y -= (dy / d) * att; f[b].z -= (dz / d) * att;
        }
        const cool = 1 - it / ITERS;
        const cl = (v) => Math.max(-9, Math.min(9, v));
        for (let i = 0; i < N; i++) {
          f[i].x -= pos[i].x * 0.005; f[i].y -= pos[i].y * 0.008; f[i].z -= pos[i].z * 0.005;
          pos[i].x += cl(f[i].x) * cool; pos[i].y += cl(f[i].y) * cool; pos[i].z += cl(f[i].z) * cool;
        }
      }
    } else {
      const K = 130;
      const settled = nodes.every((n) => positions.has(n.id));
      const ITERS = settled ? 40 : 250;
      for (let iter = 0; iter < ITERS; iter++) {
        const f = pos.map(() => ({ x: 0, y: 0 }));
        // Issue #18 / #26: exact O(n²) for small vaults (parity), Barnes-Hut
        // (O(n log n)) above BH_LIMIT — same K and 1.6 factor either way.
        repulsion(pos, f, K, 1.6, 2, pos.length);
        for (const e of edges) {
          const a = idx.get(e.a), b = idx.get(e.b);
          if (a === undefined || b === undefined) continue;
          let dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y;
          let d = Math.hypot(dx, dy) || 1;
          const att = (d - K) * 0.02;
          f[a].x += (dx / d) * att * K * 0.08; f[a].y += (dy / d) * att * K * 0.08;
          f[b].x -= (dx / d) * att * K * 0.08; f[b].y -= (dy / d) * att * K * 0.08;
        }
        const cool = 1 - iter / ITERS;
        for (let i = 0; i < pos.length; i++) {
          f[i].x += (W / 2 - pos[i].x) * 0.004;
          f[i].y += (H / 2 - pos[i].y) * 0.004;
          pos[i].x += Math.max(-8, Math.min(8, f[i].x)) * cool;
          pos[i].y += Math.max(-8, Math.min(8, f[i].y)) * cool;
        }
      }
    }

    nodes.forEach((n, i) => positions.set(n.id, pos[i]));
    return pos;
  }

  // ----------------------------------------------------------- markdown / wikilinks
  // Tiny markdown renderer: enough for vault notes (headings, lists, bold,
  // code, [[wikilinks]]). Content is HTML-escaped first. Byte-identical to the
  // copy that lived in both frontends.
  function mdToHtml(raw) {
    const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
    let body = raw;
    const fm = raw.match(/^---\n[\s\S]*?\n---\n?/);
    if (fm) body = raw.slice(fm[0].length);

    let html = "", inList = false, inCode = false;
    for (const line of esc(body).split("\n")) {
      if (line.startsWith("```")) {
        if (inList) { html += "</ul>"; inList = false; }
        inCode = !inCode;
        // Issue #48: preserve the fence language so the reader can post-process
        // ```mermaid blocks. Plain ``` output is unchanged (byte-for-byte parity).
        if (inCode) {
          const lang = line.slice(3).trim();
          html += lang ? `<pre data-lang="${lang}">` : "<pre>";
        } else {
          html += "</pre>";
        }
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

  // Resolve a wikilink target to an indexed note path (Obsidian-style: exact
  // path first, then basename). `notes` is passed explicitly instead of read
  // from a global, so the helper is reusable across pages.
  function resolveWikilink(target, notes) {
    const want = (target.endsWith(".md") ? target : target + ".md").toLowerCase();
    const base = want.split("/").pop();
    return (
      notes.find((n) => n.path.toLowerCase() === want)?.path ??
      notes.find((n) => n.path.toLowerCase().split("/").pop() === base)?.path ??
      null
    );
  }

  // Graph node label. The 3D cloud prefers the note title (folder indexes read
  // as their folder, not eight identical "index" dots); the 2D view keeps the
  // bare basename. `titleFirst` selects which — index passes true, classic
  // passes false, so each frontend keeps its current look.
  function noteLabel(note, titleFirst = true) {
    const base = note.path.split("/").pop().replace(/\.md$/, "");
    if (!titleFirst) return base;
    if (base.toLowerCase() === "index") {
      return note.title || note.path.split("/").slice(-2, -1)[0] || base;
    }
    return note.title || base;
  }

  // ----------------------------------------------------------- hidden-group visibility
  // The engine owns group policy; these helpers let the frontends apply the
  // same visibility rule in exactly one place (issue #9). `applyVisibility`
  // returns either the raw graph (when shown) or a filtered copy with hidden
  // notes/links removed — the shape the frontends assigned to state.graph.
  function hiddenGroupSet(graph) {
    return new Set(
      Object.entries(graph?.groups?.groups ?? {})
        .filter(([, traits]) => traits.includes("hidden"))
        .map(([name]) => name)
    );
  }

  function isUnderHiddenFolder(notePath, hiddenSet) {
    for (const f of hiddenSet) {
      if (f && (notePath === f || notePath.startsWith(f + "/"))) return true;
    }
    return false;
  }

  function applyVisibility(rawGraph, { showHidden = false, hiddenFolders = [] } = {}) {
    if (!rawGraph) return rawGraph;
    const hiddenGroups = hiddenGroupSet(rawGraph);
    const isHidden = (n) => hiddenGroups.has(n.group) || isUnderHiddenFolder(n.path, hiddenFolders);
    const hiddenCount = rawGraph.notes.filter(isHidden).length;
    if (showHidden || !hiddenCount) return rawGraph;
    const visible = new Set(rawGraph.notes.filter((n) => !isHidden(n)).map((n) => n.path));
    return {
      ...rawGraph,
      notes: rawGraph.notes.filter((n) => visible.has(n.path)),
      links: rawGraph.links.filter((l) => visible.has(l.source) && visible.has(l.target)),
      counts: { ...rawGraph.counts, notes: visible.size },
    };
  }

  window.MindlinkUI = {
    hash01,
    seedPos,
    forceLayout,
    mdToHtml,
    resolveWikilink,
    noteLabel,
    hiddenGroupSet,
    isUnderHiddenFolder,
    applyVisibility,
  };
})();
