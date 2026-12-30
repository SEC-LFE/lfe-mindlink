// Pins the 3D cloud's rules (see cloudModel.js). Run: node --test interface/cloudModel.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { buildCloudContext, planFrame, degreeMap, centerOf, isHub, MAX_LABELS } from "./cloudModel.js";

// hub h connects to a b c; c connects to d; e is isolated; p is a pending note linked to a.
const nodes = ["h", "a", "b", "c", "d", "e"].map((id) => ({ id, label: id, note: { path: id, tags: id === "a" ? ["x"] : [] } }));
nodes.push({ id: "pending:1", label: "p", pending: true });
const edges = [
  { a: "h", b: "a" }, { a: "h", b: "b" }, { a: "h", b: "c" }, { a: "c", b: "d" },
  { a: "pending:1", b: "a", pending: true },
];
const cam = { yaw: 0, pitch: 0, dist: 640, tx: 0, ty: 0, tz: 0 };
const spread1 = (ids) => new Map(ids.map((id, i) => [id, { x: (i - 3) * 90, y: (i % 2) * 60, z: 0 }]));
const positions = spread1(nodes.map((n) => n.id));

const ctxOf = (o = {}) => buildCloudContext({ nodes, edges, selected: null, focus: null, hover: null, ...o });
const view = (ctx, o = {}) => ({
  positions, cam, W: 900, H: 600, spread: 1, threadsAll: false,
  selected: null, focus: null, hover: null,
  labels: nodes.map((n) => ({ id: n.id, text: n.label })), ...o,
});
const plan = (cOpts = {}, vOpts = {}) => { const ctx = ctxOf(cOpts); return { ctx, ...planFrame(ctx, view(ctx, vOpts)) }; };
const solidThreads = (p) => p.threads.filter((t) => t.kind !== "pending");

test("degree counts every link, including pending ones", () => {
  const d = degreeMap(edges);
  assert.equal(d.get("h"), 3);
  assert.equal(d.get("a"), 2);
  assert.equal(d.get("e"), undefined);
});

test("the centre is the selection when it exists, else the most-connected real note", () => {
  const d = degreeMap(edges);
  assert.equal(centerOf(nodes, d, null), "h");
  assert.equal(centerOf(nodes, d, "d"), "d");
  assert.equal(centerOf(nodes, d, "gone"), "h");
  assert.notEqual(centerOf(nodes, d, null), "pending:1");
});

test("threads stay hidden until a note is selected or focused", () => {
  assert.equal(solidThreads(plan()).length, 0, "nothing selected → no solid threads");
  assert.equal(solidThreads(plan({}, { selected: "c" })).length, 2, "selected c → its two threads");
  assert.equal(solidThreads(plan({}, { focus: "d" })).length, 1, "focused d → its one thread");
});

test("threadsAll restores the whole web; pending threads always show", () => {
  assert.equal(solidThreads(plan({}, { threadsAll: true })).length, 4);
  assert.equal(plan().threads.filter((t) => t.kind === "pending").length, 1);
});

test("selected and focus are separate: closing the card keeps the lines but drops the emphasis", () => {
  const cardOpen = plan({ selected: "c", focus: "c" }, { selected: "c", focus: "c" });
  assert.ok(cardOpen.ctx.n1, "focus builds a neighbourhood");
  const cardClosed = plan({ selected: "c", focus: null }, { selected: "c", focus: null });
  assert.equal(cardClosed.ctx.n1, null, "no focus → no neighbourhood");
  assert.equal(solidThreads(cardClosed).length, 2, "the selected note's lines remain");
  assert.equal(cardClosed.ctx.emphasis("b"), 1, "nothing is dimmed");
});

test("emphasis: focus neighbourhood 1, two hops 0.45, everything else 0.12; hover previews it", () => {
  const ctx = ctxOf({ focus: "c" });
  assert.deepEqual(["c", "h", "d"].map(ctx.emphasis), [1, 1, 1]);
  assert.deepEqual(["a", "b"].map(ctx.emphasis), [0.45, 0.45], "two hops away");
  assert.equal(ctx.emphasis("e"), 0.12, "unconnected");
  const hovered = ctxOf({ hover: "d" });
  assert.equal(hovered.emphasis("c"), 1);
  assert.equal(hovered.emphasis("e"), 0.12);
  assert.equal(ctxOf({ focus: "c", hover: "e" }).emphasis("e"), 0.12, "focus wins over hover");
});

test("a filter dims what it excludes, but never the focus neighbourhood or pending notes", () => {
  const onlyTagX = () => (note) => note.tags.includes("x");
  const ctx = ctxOf({ activeFilter: onlyTagX });
  assert.equal(ctx.emphasis("a"), 1);
  assert.equal(ctx.emphasis("b"), 0.12);
  assert.equal(ctx.emphasis("pending:1"), 1);
  const focused = ctxOf({ focus: "c", activeFilter: onlyTagX });
  assert.equal(focused.emphasis("h"), 1, "neighbour of the focus stays visible");
  assert.equal(focused.emphasis("e"), 0.12);
});

test("the filter is read live, not captured when the context was built", () => {
  let on = false;
  const ctx = ctxOf({ activeFilter: () => (on ? () => false : null) });
  assert.equal(ctx.emphasis("a"), 1);
  on = true;
  assert.equal(ctx.emphasis("a"), 0.12);
});

test("big vaults keep pending, centre, selection, neighbours, then the best-connected, up to the cap", () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ id: "n" + i, label: "n" + i, note: { path: "n" + i, tags: [] } }));
  many.push({ id: "pending:z", label: "z", pending: true });
  const links = many.slice(1, 11).map((n) => ({ a: "n0", b: n.id })); // n0 is a hub
  const ctx = buildCloudContext({ nodes: many, edges: links, selected: "n39", focus: "n20", hover: null, maxLabels: 15 });
  const ids = new Set(ctx.labelIds);
  for (const must of ["pending:z", "n39", "n20", "n0"]) assert.ok(ids.has(must), must);
  assert.ok(ctx.labelIds.length <= 15 + 1);
  assert.equal(buildCloudContext({ nodes, edges, selected: null, focus: null, hover: null }).labelIds.length, nodes.length, "small vaults label everything");
  assert.equal(MAX_LABELS, 320);
});

test("hubs are notes with 5+ links that are not pending", () => {
  const star = ["c", "1", "2", "3", "4", "5"].map((id) => ({ id, label: id }));
  const ctx = buildCloudContext({ nodes: star, edges: ["1", "2", "3", "4", "5"].map((b) => ({ a: "c", b })), selected: null, focus: null, hover: null });
  assert.equal(isHub(ctx, "c"), true);
  assert.equal(isHub(ctx, "1"), false);
});

test("projection: spread widens the picture; notes behind the camera are dropped", () => {
  const near = plan({}, { spread: 1 }).nodes.get("a"), wide = plan({}, { spread: 2 }).nodes.get("a");
  assert.ok(Math.abs(wide.x - 450) > Math.abs(near.x - 450), "spread moves notes away from the centre");
  const behind = new Map(positions); behind.set("e", { x: 0, y: 0, z: -2000 });
  const p = planFrame(ctxOf(), view(ctxOf(), { positions: behind }));
  assert.equal(p.nodes.has("e"), false);
  assert.equal(p.nodes.has("a"), true);
  const missing = planFrame(ctxOf(), view(ctxOf(), { positions: new Map() }));
  assert.equal(missing.nodes.size, 0);
});

test("label declutter: an overlapping ordinary label is culled, the higher-priority one stays", () => {
  const ns = [{ id: "big", label: "big" }, { id: "x", label: "x" }, { id: "y", label: "y" }];
  const es = [{ a: "big", b: "x" }, { a: "big", b: "y" }];
  const ctx = buildCloudContext({ nodes: ns, edges: es, selected: null, focus: null, hover: null });
  const pos = new Map([["big", { x: 0, y: 0, z: 0 }], ["x", { x: 2, y: 1, z: 0 }], ["y", { x: 400, y: 0, z: 0 }]]);
  const p = planFrame(ctx, { positions: pos, cam, W: 900, H: 600, spread: 1, threadsAll: false, selected: null, focus: null, hover: null,
    labels: ns.map((n) => ({ id: n.id, text: "a long label " + n.id })) });
  assert.equal(p.labels.get("big").visible, true, "the more connected note keeps its label");
  assert.equal(p.labels.get("x").visible, false, "the overlapping one is culled");
  assert.equal(p.labels.get("y").visible, true, "a distant one is unaffected");
});

test("essential labels are never culled for overlap: focus, hover, neighbours, pending", () => {
  const ns = [{ id: "f", label: "f" }, { id: "n", label: "n" }, { id: "h", label: "h" }, { id: "p", label: "p", pending: true }];
  const es = [{ a: "f", b: "n" }];
  const ctx = buildCloudContext({ nodes: ns, edges: es, selected: "f", focus: "f", hover: "h" });
  const pos = new Map(ns.map((n, i) => [n.id, { x: i, y: 0, z: 0 }])); // all stacked
  const p = planFrame(ctx, { positions: pos, cam, W: 900, H: 600, spread: 1, threadsAll: false, selected: "f", focus: "f", hover: "h",
    labels: ns.map((n) => ({ id: n.id, text: "stacked label " + n.id })) });
  for (const id of ["f", "n", "h", "p"]) assert.equal(p.labels.get(id).visible, true, id);
});

test("receded labels are shelved (hidden) unless essential or keyboard-focused", () => {
  const ctx = ctxOf({ focus: "c" });
  const p = planFrame(ctx, view(ctx, { focus: "c" }));
  assert.equal(p.labels.get("e").visible, false, "unconnected note recedes");
  const kb = planFrame(ctx, view(ctx, { focus: "c", activeLabelId: "e" }));
  assert.equal(kb.labels.get("e").visible, true, "keyboard focus keeps it");
});

test("property: no two ordinary visible labels overlap, on a dense grid", () => {
  const ns = Array.from({ length: 400 }, (_, i) => ({ id: "g" + i, label: "note " + i, note: { path: "g" + i, tags: [] } }));
  const pos = new Map(ns.map((n, i) => [n.id, { x: (i % 20) * 22 - 220, y: Math.floor(i / 20) * 14 - 140, z: 0 }]));
  const ctx = buildCloudContext({ nodes: ns, edges: [], selected: null, focus: null, hover: null });
  const p = planFrame(ctx, { positions: pos, cam, W: 900, H: 600, spread: 1, threadsAll: false, selected: null, focus: null, hover: null,
    labels: ns.map((n) => ({ id: n.id, text: n.label })) });
  const placed = [...p.labels].filter(([, l]) => l.visible).map(([id, l]) => ({ id, ...l }));
  assert.ok(placed.length > 0 && placed.length < 400, "some are culled, some placed");
  const boxes = placed.map((l) => {
    const text = ns.find((n) => n.id === l.id).label;
    const w = (text.length * 6.4 + 10) * l.scale, h = 16 * l.scale;
    return { x: l.x - w / 2, y: l.y - h, w, h };
  });
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const A = boxes[i], B = boxes[j];
    assert.ok(!(A.x < B.x + B.w && A.x + A.w > B.x && A.y < B.y + B.h && A.y + A.h > B.y), `${placed[i].id} overlaps ${placed[j].id}`);
  }
});

test("a device-root sized graph plans a frame in well under a second", () => {
  const N = 5000;
  const ns = Array.from({ length: N }, (_, i) => ({ id: "m" + i, label: "m" + i, note: { path: "m" + i, tags: [] } }));
  const es = Array.from({ length: N * 4 }, (_, i) => ({ a: "m" + (i % N), b: "m" + ((i * 7 + 1) % N) }));
  const pos = new Map(ns.map((n, i) => [n.id, { x: (i % 71) * 8 - 280, y: (i % 53) * 8 - 210, z: (i % 37) * 8 - 150 }]));
  const ctx = buildCloudContext({ nodes: ns, edges: es, selected: "m1", focus: "m1", hover: null });
  const t0 = performance.now();
  planFrame(ctx, { positions: pos, cam, W: 900, H: 600, spread: 1, threadsAll: true, selected: "m1", focus: "m1", hover: null,
    labels: ctx.labelIds.map((id) => ({ id, text: id })) });
  assert.ok(performance.now() - t0 < 1000);
});
