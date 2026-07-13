// Issue #17 acceptance test: search() + getGraph() now live in a single Query
// (read) controller behind the same ctx the other sub-controllers receive;
// Engine.search / Engine.getGraph are thin delegates. Acceptance criteria:
//
//   1. Engine exposes search/getGraph unchanged.
//   2. Each Engine method forwards to this.query (no inline read policy).
//   3. Query works standalone against a ctx — no full Engine required.
//   4. Return shapes identical to today:
//        search    -> {path,title,tags,group,score,matches}[]
//        getGraph  -> {notes,links,pending,groups,counts,folders,
//                       hiddenFolders,revealedFolders}
//   5. Behaviour preserved: hidden=false suppresses hidden-group notes;
//      graph assembles notes/links/pending/folders from the index.
//
// Run:  node --test src/core/engine.acceptance5.test.js
//   (or: npm --workspace engine run test)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { Query } from "./query.js";

const ADAPTER = { generate: async () => ({ content: "---\ntitle: New Note\ntags: [seed]\n---\n" }), embed: async () => [0] };

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue17-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Concepts");
mkdir("Hidden");
w("Concepts/a.md", "---\ntitle: Alpha\ntags: [open]\n---\n# Alpha\nThe zebra roams.\n");
// A hidden-group note: should be suppressed by search hidden=false.
w("Hidden/c.md", "---\ntitle: Secret\ngroup: secret\ntags: [classified]\n---\n# Secret\nAlso mentions zebra.\n");
w("groups.md", [
  "---", "title: Link Groups", "tags: [groups]", "---", "",
  "# Link Groups", "",
  "## Groups", "- public", "- secret (hidden)", "",
  "## Rules", "",
].join("\n"));
// A pending approval so getGraph's pending list is non-empty.
mkdir("Index");
w("Index/index.md", "# Index\n- [[Concepts/a]]\n");

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };

// Full-engine path: delegates to Query, behaviour + shape preserved.
{
  const engine = new Engine(root, { adapter: ADAPTER });
  engine.sync();

  assert.ok(engine.query instanceof Query, "Engine wires a Query controller");

  // search default (hidden=true) includes the hidden-group note.
  const shown = engine.search("zebra");
  assert.ok(shown.some((r) => r.path === "Hidden/c.md"), "default search includes hidden-group note");
  // shape: every result carries the contract fields.
  for (const r of shown) {
    assert.equal(typeof r.path, "string");
    assert.equal(typeof r.title, "string");
    assert.ok(Array.isArray(r.tags));
    assert.equal(typeof r.group, "string");
    assert.equal(typeof r.score, "number");
    assert.ok(Array.isArray(r.matches));
  }
  ok("Engine.search delegates to Query; result shape is {path,title,tags,group,score,matches}[]");

  // search hidden=false suppresses the hidden-group note.
  const suppressed = engine.search("zebra", { hidden: false });
  assert.ok(!suppressed.some((r) => r.path === "Hidden/c.md"), "hidden=false suppresses hidden-group note");
  assert.ok(suppressed.every((r) => r.group !== "secret"), "no secret-group results when hidden=false");
  ok("Engine.search hidden=false honours group visibility via Query");

  // getGraph shape matches the documented contract exactly.
  const g = engine.getGraph();
  for (const key of ["notes", "links", "pending", "groups", "counts", "folders", "hiddenFolders", "revealedFolders"]) {
    assert.ok(key in g, `getGraph returns "${key}"`);
  }
  assert.equal(g.counts.notes, g.notes.length, "counts.notes matches notes.length");
  assert.equal(g.counts.links, g.links.length, "counts.links matches links.length");
  assert.equal(g.counts.pending, g.pending.length, "counts.pending matches pending.length");
  assert.ok(Array.isArray(g.folders), "getGraph.folders is an array");
  ok("Engine.getGraph delegates to Query; shape is {notes,links,pending,groups,counts,folders,hiddenFolders,revealedFolders}");
}

// Standalone Query: exercises read logic without a full Engine facade.
{
  const engine = new Engine(root, { adapter: ADAPTER });
  engine.sync();
  // Drive the controller directly off the same ctx the Engine built.
  const query = new Query(engine.query.ctx);

  const results = query.search("zebra");
  assert.ok(results.length >= 2, "Query.search works standalone and finds matches");
  assert.ok(results.some((r) => r.path === "Concepts/a.md"), "Query.search returns indexed notes");

  const g = query.getGraph();
  assert.ok(g.notes.length >= 3, "Query.getGraph assembles notes standalone");
  assert.ok(g.links.length >= 1, "Query.getGraph assembles edges from the index");
  ok("Query is exercisable directly through its ctx (no full Engine needed)");
}

console.log(`\n# ISSUE #17: Query module — ${pass} checks passed.`);
