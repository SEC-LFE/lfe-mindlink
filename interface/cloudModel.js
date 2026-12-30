// cloudModel.js — the pure decisions behind the 3D cloud.
//
// index.html used to mix three things inside drawCloud/syncLabels: what to
// show (which threads, which labels, how strongly), the camera math that places
// it, and the canvas/DOM painting. This module owns the first two, with no DOM,
// canvas or page globals, so the rules can be pinned by Node tests
// (cloudModel.test.js). index.html keeps painting: colours, themes, the label
// <button> elements and events.
//
// Two steps, matching the cadence the cloud already ran at:
//
//   buildCloudContext(...)  runs when the graph, selection, focus, hover or
//                           filter changes: neighbourhoods, per-note emphasis,
//                           the derived centre, which notes get a label.
//   planFrame(ctx, view)    runs every frame: projection, which threads show
//                           and how strongly, label placement + overlap culling.
//
// Three different "selections" stay distinct on purpose:
//   selected  the note selected in the app (survives closing the note card)
//   focus     the note whose card is open (closing the card clears it)
//   hover     the note under the pointer (previews the focus emphasis)
// The centre is derived: selected if it exists, else the most-connected note.

export const FOCAL = 640;          // perspective focal length (px)
export const MAX_LABELS = 320;     // label cap for big vaults
export const HUB_DEGREE = 5;       // degree at which a note counts as a hub

/** Number of links touching each node id. */
export function degreeMap(edges) {
  const degree = new Map();
  for (const e of edges) {
    degree.set(e.a, (degree.get(e.a) || 0) + 1);
    degree.set(e.b, (degree.get(e.b) || 0) + 1);
  }
  return degree;
}

/** The selected note if it is in the graph, else the most-connected real note. */
export function centerOf(nodes, degree, selected) {
  const valid = new Set(nodes.map((n) => n.id));
  return selected && valid.has(selected)
    ? selected
    : nodes.filter((n) => !n.pending).sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0))[0]?.id;
}

/**
 * Slow step. Call again whenever any input changes.
 *
 * @param {object} o
 * @param {{id:string,label:string,pending?:boolean,note?:object}[]} o.nodes
 * @param {{a:string,b:string,pending?:boolean}[]} o.edges
 * @param {Map<string,number>} [o.degree]   defaults to degreeMap(edges)
 * @param {string|null} o.selected
 * @param {string|null} o.focus
 * @param {string|null} o.hover
 * @param {() => (null | ((note:object) => boolean))} [o.activeFilter]
 *        returns null when no filter is active, else a predicate telling whether
 *        a note passes it. Called lazily so the live filter is always honoured.
 * @param {number} [o.maxLabels]
 */
export function buildCloudContext({ nodes, edges, degree, selected, focus, hover, activeFilter = () => null, maxLabels = MAX_LABELS }) {
  degree = degree ?? degreeMap(edges);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const center = centerOf(nodes, degree, selected);

  // Selection wins; hovering previews the same emphasis when nothing is focused.
  const src = focus ?? hover;
  let n1 = null, n2 = null;
  if (src) {
    n1 = new Set([src]);
    for (const e of edges) {
      if (e.a === src) n1.add(e.b);
      if (e.b === src) n1.add(e.a);
    }
    n2 = new Set();
    for (const e of edges) {
      if (n1.has(e.a) && !n1.has(e.b)) n2.add(e.b);
      if (n1.has(e.b) && !n1.has(e.a)) n2.add(e.a);
    }
  }

  // 1 = full strength, 0.45 = two hops away, 0.12 = receded.
  function emphasis(id) {
    let e = 1;
    if (n1) e = n1.has(id) ? 1 : n2.has(id) ? 0.45 : 0.12;
    // The unified filter composes with focus, but a focus's direct neighbourhood
    // always shows, and pending (unapproved) notes are never dimmed by it.
    const passes = activeFilter();
    if (passes && !id.startsWith("pending:") && !n1?.has(id)) {
      const node = byId.get(id);
      if (!node || !node.note || !passes(node.note)) e = Math.min(e, 0.12);
    }
    return e;
  }

  // Which notes get a label. Small vaults label everything; big ones keep
  // pending, the centre, the selection, the focus neighbourhood, then the
  // best-connected notes up to the cap.
  let labelIds = nodes.map((n) => n.id);
  if (nodes.length > maxLabels) {
    const keep = new Set(nodes.filter((n) => n.pending).map((n) => n.id));
    if (center) keep.add(center);
    if (selected) keep.add(selected);
    if (n1) for (const id of n1) keep.add(id);
    [...nodes]
      .sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0))
      .slice(0, maxLabels - keep.size)
      .forEach((n) => keep.add(n.id));
    labelIds = nodes.filter((n) => keep.has(n.id)).map((n) => n.id);
  }

  return { nodes, edges, degree, byId, center, n1, n2, emphasis, labelIds, selected, focus, hover };
}

/** True if this note is drawn with the "hub" label treatment. */
export function isHub(ctx, id) {
  return (ctx.degree.get(id) || 0) >= HUB_DEGREE && !ctx.byId.get(id)?.pending;
}

/**
 * Fast step. Everything that can change without a new context: camera,
 * viewport, spread, the thread mode, and the live selection/hover/focus.
 *
 * @param {ReturnType<typeof buildCloudContext>} ctx
 * @param {object} view
 * @param {Map<string,{x:number,y:number,z:number}>} view.positions
 * @param {{yaw:number,pitch:number,dist:number,tx:number,ty:number,tz:number}} view.cam
 * @param {number} view.W
 * @param {number} view.H
 * @param {number} view.spread
 * @param {boolean} view.threadsAll        draw every thread, not only the selected note's
 * @param {string|null} view.selected      live (may be newer than ctx.selected)
 * @param {string|null} view.focus
 * @param {string|null} view.hover
 * @param {string|null} [view.activeLabelId]   label that has keyboard focus
 * @param {{id:string,text:string}[]} view.labels  existing labels, in their stable order
 */
export function planFrame(ctx, view) {
  const { positions, cam, W, H, spread, threadsAll, selected, focus, hover, activeLabelId = null } = view;
  const centerId = ctx.center;
  const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
  const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);

  // ---- projection: nodes in front of the camera, with size and depth fade
  const nodes = new Map();
  for (const n of ctx.nodes) {
    const p = positions.get(n.id);
    if (!p) continue;
    const x0 = (p.x - cam.tx) * spread, y0 = (p.y - cam.ty) * spread, z0 = (p.z - cam.tz) * spread;
    const x1 = x0 * cy + z0 * sy, z1 = -x0 * sy + z0 * cy;
    const y2 = y0 * cp - z1 * sp, z2 = y0 * sp + z1 * cp;
    const zc = z2 + cam.dist;
    if (zc < 60) continue;
    const s = FOCAL / zc;
    const deg = ctx.degree.get(n.id) || 0;
    // Degree on a log curve: hubs grow but never balloon.
    const rBase = 3 + Math.log1p(deg) / Math.log1p(24) * 7;
    const a = 1 - 0.78 * Math.max(0, Math.min(1, (zc - (cam.dist - 280)) / 560));
    nodes.set(n.id, { x: W / 2 + x1 * s, y: H / 2 + y2 * s, r: rBase * s, s, a, n });
  }

  // ---- threads: hidden until a note is selected/focused, unless threadsAll
  const threads = [];
  for (const e of ctx.edges) {
    const a = nodes.get(e.a), b = nodes.get(e.b);
    if (!a || !b) continue;
    const da = Math.min(a.a, b.a);
    const em = Math.min(ctx.emphasis(e.a), ctx.emphasis(e.b));
    const hot = !e.pending && [e.a, e.b].some((id) => id === hover || id === focus || id === centerId);
    if (!e.pending && !threadsAll && ![e.a, e.b].some((id) => id === focus || id === selected)) continue;
    const kind = e.pending ? "pending" : hot && em === 1 ? "hot" : "plain";
    threads.push({ kind, da, em, x1: a.x, y1: a.y, x2: b.x, y2: b.y });
  }

  // ---- labels: priority order, essential ones always placed, the rest culled
  // when they would overlap one already placed.
  const pendingOf = (id) => !!ctx.byId.get(id)?.pending;
  const boxes = [];
  const prio = (id) =>
    (id === centerId || id === hover || id === focus ? 1e6 : 0) +
    (ctx.n1?.has(id) || pendingOf(id) ? 1e5 : 0) +
    (ctx.degree.get(id) || 0) * 10 + (nodes.get(id)?.a ?? 0);
  const ordered = [...view.labels].sort((A, B) => prio(B.id) - prio(A.id));
  const labels = new Map();
  for (const { id, text } of ordered) {
    const p = nodes.get(id);
    const em = ctx.emphasis(id);
    const pending = pendingOf(id);
    const neighbor = !!ctx.n1?.has(id);
    const hub = isHub(ctx, id);
    const important = id === centerId || id === hover || id === focus ||
      neighbor || hub || pending || activeLabelId === id;
    const shelved = em <= 0.12 && !neighbor && !pending &&
      id !== focus && id !== hover && activeLabelId !== id;
    if (!p || shelved || (p.a < 0.42 && !important)) { labels.set(id, { visible: false }); continue; }
    const scale = Math.max(0.75, Math.min(1.15, p.s));
    const lw = (text.length * 6.4 + 10) * scale, lh = 16 * scale;
    const lx = p.x - lw / 2, ly = p.y - p.r - 4 - lh;
    const forced = id === centerId || id === hover || id === focus || neighbor || pending;
    if (!forced && boxes.some((b) => lx < b.x + b.w && lx + lw > b.x && ly < b.y + b.h && ly + lh > b.y)) {
      labels.set(id, { visible: false });
      continue;
    }
    boxes.push({ x: lx, y: ly, w: lw, h: lh });
    const base = important ? Math.max(0.75, p.a) : p.a;
    const mul = (neighbor || id === focus || id === hover) ? 1 : pending ? Math.max(em, 0.35) : em;
    labels.set(id, { visible: true, x: p.x, y: p.y - p.r - 4, scale, opacity: base * mul });
  }

  return { nodes, threads, labels };
}
