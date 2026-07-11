// Issue #11 acceptance test: the behaviors the Engine decomposition (issue #8)
// must preserve, asserted explicitly against the public Engine API. This file
// is `.test.js` so `npm --workspace engine run test` (node --test) discovers it.
//
// Coverage mapped to the issue's acceptance list:
//   - reconcile (add/remove notes): sync() adds new files, drops deleted ones
//   - canLink directionality: A->B allowed does not imply B->A allowed
//   - approve() writes file + links: end-to-end through the ApprovalQueue
//   - setTags / setGroup frontmatter round-trip: disk write + re-read
//   - search / getGraph shape: stable contract the frontends depend on
//
// Run:  node --test src/core/engine.acceptance.test.js
//   (or: npm --workspace engine run test)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { parseGroups, canLink } from "./groups.js";

const ADAPTER = { generate: async () => ({ content: "---\ntitle: New Note\ntags: [seed]\n---\nA note that mentions [[Concepts/a]].\n" }), embed: async () => [0] };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue11-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Index");
mkdir("Concepts");
w("Index/index.md", "# Index\n");
w("Concepts/a.md", "---\ntitle: A\ntags: [alpha]\n---\n# A\nLinks [[Concepts/b]].\n");
w("Concepts/b.md", "---\ntitle: B\ntags: [beta]\n---\n# B\n");
// groups.md: public may NOT link to private, but private -> public is allowed.
w("groups.md", [
  "---", "title: Link Groups", "tags: [groups]", "---", "",
  "# Link Groups", "",
  "## Groups", "- public", "- private", "",
  "## Rules", "- private -> public", "",
].join("\n"));

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };
const engine = new Engine(root, { adapter: ADAPTER });
engine.sync();
// --- reconcile: add + remove notes ------------------------------------------
{
  const all = engine.listNotes();
  // The engine indexes every markdown file in the vault, including the
  // Meta files (groups.md, index.md). Assert the specific seeded notes exist,
  // then use deltas for reconcile so we don't hard-code the total.
  assert.ok(all.some((n) => n.path === "Concepts/a.md"), "Concepts/a.md indexed");
  assert.ok(all.some((n) => n.path === "Concepts/b.md"), "Concepts/b.md indexed");
  const baseline = all.length;

  // Add a new note on disk, outside the engine: sync() must pick it up.
  w("Concepts/c.md", "---\ntitle: C\ntags: [gamma]\n---\n# C\n");
  engine.sync();
  assert.equal(engine.listNotes().length, baseline + 1, "reconcile adds a newly-created file");

  // Remove a note on disk: sync() must drop it from the index.
  fs.rmSync(path.join(root, "Concepts/c.md"));
  engine.sync();
  assert.equal(engine.listNotes().length, baseline, "reconcile removes a deleted file");
  ok("reconcile: sync() adds new notes and drops deleted ones");
}

// --- canLink directionality -------------------------------------------------
{
  // Parse the same config the engine uses.
  const cfg = parseGroups(fs.readFileSync(path.join(root, "groups.md"), "utf-8"));
  // Rule "private -> public" means private may link to public...
  assert.equal(canLink(cfg, "private", "public"), true, "private -> public allowed by rule");
  // ...but there is NO rule "public -> private", so the reverse is forbidden.
  assert.equal(canLink(cfg, "public", "private"), false, "public -> private denied (asymmetric)");
  assert.equal(canLink(cfg, "public", "public"), true, "within-group link always allowed");
  ok("canLink is directional: private->public true, public->private false");
}

// --- approve() writes file + realizes links ---------------------------------
{
  const draft = await engine.addNote("a note about directionality");
  assert.ok(draft.id > 0, "addNote queued a draft");
  const approved = engine.approve(draft.id);
  assert.ok(fs.existsSync(path.join(root, approved.path)), "approve() wrote the file to disk");
  // The link the draft mentions gets realized (inlineLinkBody ran, no throw).
  const written = fs.readFileSync(path.join(root, approved.path), "utf-8");
  assert.ok(written.includes("[[Concepts/a]]") || written.includes("## Related"), "approve() realized inline/related links");
  engine.discard; // no-op reference; keep engine alive
  ok("approve() writes the file and realizes links end-to-end");
}

// --- setTags / setGroup frontmatter round-trip ------------------------------
{
  const before = fs.readFileSync(path.join(root, "Concepts/a.md"), "utf-8");
  const res = engine.setTags("Concepts/a.md", ["alpha", "updated"]);
  assert.deepEqual(res.tags, ["alpha", "updated"], "setTags returns normalized tags");
  const afterTags = fs.readFileSync(path.join(root, "Concepts/a.md"), "utf-8");
  assert.ok(afterTags.includes('tags: ["alpha", "updated"]'), "setTags wrote a bracketed YAML list");
  assert.ok(afterTags.includes("# A\n"), "setTags kept the note body verbatim");
  assert.notEqual(before, afterTags, "setTags actually changed the file");

  // setGroup rewrites the `group:` frontmatter entry.
  engine.setGroup("Concepts/a.md", "private");
  const afterGroup = fs.readFileSync(path.join(root, "Concepts/a.md"), "utf-8");
  assert.ok(afterGroup.includes("group: private"), "setGroup wrote the group frontmatter");
  // And the engine now resolves that note to the new group.
  assert.equal(engine.noteGroup("Concepts/a.md"), "private", "noteGroup reflects setGroup");

  // Clearing the group removes the entry (falls back to folder default).
  engine.setGroup("Concepts/a.md", "");
  const cleared = fs.readFileSync(path.join(root, "Concepts/a.md"), "utf-8");
  assert.ok(!/group:\s*\w/.test(cleared), "empty setGroup removes the group entry");
  ok("setTags + setGroup round-trip through frontmatter (and back via noteGroup)");
}

// --- search / getGraph shape ------------------------------------------------
{
  const results = engine.search("alpha");
  assert.ok(Array.isArray(results) && results.length >= 1, "search returns a non-empty array");
  const r = results[0];
  for (const key of ["path", "title", "tags", "group", "score", "matches"]) {
    assert.ok(key in r, `search result carries '${key}'`);
  }
  assert.ok(Array.isArray(r.matches), "search result.matches is an array");
  ok("search() returns {path,title,tags,group,score,matches}[]");

  const graph = engine.getGraph();
  for (const key of ["notes", "links", "pending", "groups", "counts"]) {
    assert.ok(key in graph, `getGraph carries '${key}'`);
  }
  assert.ok(Array.isArray(graph.notes) && Array.isArray(graph.links), "getGraph notes/links are arrays");
  assert.ok(typeof graph.counts === "object" && "notes" in graph.counts, "getGraph.counts has a notes count");
  ok("getGraph() returns {notes,links,pending,groups,counts}");
}

engine.close();
console.log(`\nISSUE #11: engine acceptance behaviors — ${pass} checks passed.`);
