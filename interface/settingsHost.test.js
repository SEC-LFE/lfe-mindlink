import { test } from "node:test";
import assert from "node:assert/strict";
import { createSettingsHost } from "./settingsHost.js";

// Minimal stand-ins for a container and its children.
function fakeBody() {
  const body = {
    children: [],
    set innerHTML(v) { this.children = []; },
    appendChild(el) { el.parent = this; this.children.push(el); return el; },
  };
  return body;
}
const el = (name) => ({
  name,
  parent: null,
  replaceWith(n) {
    const i = this.parent.children.indexOf(this);
    this.parent.children[i] = n;
    n.parent = this.parent;
    this.parent = null;
  },
});
const names = (body) => body.children.map((c) => c.name);
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

test("sections mount in the order they are added", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const t = host.begin();
  await host.add(t, "a", async () => el("a"));
  await host.add(t, "b", async () => el("b"));
  await host.add(t, "c", async () => el("c"));
  assert.deepEqual(names(body), ["a", "b", "c"]);
  assert.deepEqual(host.ids(), ["a", "b", "c"]);
});

test("reload swaps only that section, in place, and leaves the others as the same objects", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const t = host.begin();
  let n = 0;
  await host.add(t, "a", async () => el("a"));
  await host.add(t, "b", async () => el("b" + n++));
  await host.add(t, "c", async () => el("c"));
  const [a, , c] = body.children;
  assert.equal(await host.reload("b"), true);
  assert.deepEqual(names(body), ["a", "b1", "c"]);
  assert.equal(body.children[0], a);
  assert.equal(body.children[2], c);
});

test("builders are told whether the data may be shared (full render) or must be refetched (reload)", async () => {
  const host = createSettingsHost(fakeBody());
  const seen = [];
  const t = host.begin();
  await host.add(t, "a", async ({ fresh }) => { seen.push(fresh); return el("a"); });
  await host.reload("a");
  assert.deepEqual(seen, [false, true]);
});

test("reload of an unknown or unbuildable section changes nothing", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const t = host.begin();
  let ok = true;
  await host.add(t, "a", async () => (ok ? el("a") : null));
  const before = body.children[0];
  assert.equal(await host.reload("nope"), false);
  ok = false;
  assert.equal(await host.reload("a"), false);
  assert.equal(body.children[0], before);
});

test("a section that cannot be built at first is simply not mounted", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const t = host.begin();
  assert.equal(await host.add(t, "a", async () => null), false);
  assert.deepEqual(names(body), []);
  assert.equal(host.has("a"), false);
});

test("a newer full render drops sections still being built by an older one", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const slow = deferred();
  const t1 = host.begin();
  const p = host.add(t1, "old", async () => { await slow.p; return el("old"); });
  const t2 = host.begin();
  await host.add(t2, "new", async () => el("new"));
  slow.resolve();
  assert.equal(await p, false);
  assert.deepEqual(names(body), ["new"]);
  assert.deepEqual(host.ids(), ["new"]);
});

test("two reloads of one section: the later one wins even if the earlier finishes last", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const t = host.begin();
  const gates = [];
  let i = 0;
  await host.add(t, "a", async ({ fresh }) => {
    if (!fresh) return el("a0");
    const d = deferred(); gates.push(d); const mine = ++i;
    await d.p; return el("a" + mine);
  });
  const r1 = host.reload("a");
  const r2 = host.reload("a");
  gates[1].resolve(); await r2;
  gates[0].resolve();
  assert.equal(await r1, false);
  assert.deepEqual(names(body), ["a2"]);
});

test("a reload that finishes after a full re-render is discarded", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const gate = deferred();
  const t1 = host.begin();
  await host.add(t1, "a", async ({ fresh }) => { if (fresh) await gate.p; return el(fresh ? "stale" : "a1"); });
  const r = host.reload("a");
  const t2 = host.begin();
  await host.add(t2, "a", async () => el("a2"));
  gate.resolve();
  assert.equal(await r, false);
  assert.deepEqual(names(body), ["a2"]);
});

test("reloadAll rebuilds the listed sections and nothing else", async () => {
  const body = fakeBody();
  const host = createSettingsHost(body);
  const t = host.begin();
  const count = { a: 0, b: 0, c: 0 };
  for (const id of ["a", "b", "c"]) await host.add(t, id, async () => el(id + count[id]++));
  assert.deepEqual(await host.reloadAll(["a", "c"]), [true, true]);
  assert.deepEqual(names(body), ["a1", "b0", "c1"]);
});
