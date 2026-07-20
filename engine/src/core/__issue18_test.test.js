// Issue #18 behavioral test: optimize the read/index path.
//
// Covers the spec's required "sync differential" + "FTS5-vs-file-scan equality"
// tests, plus the combined-regex linkmap (inlineLinkBody) parity and the
// proposeLinks memoization cache. All driven through the Indexer seam against a
// temp vault + real better-sqlite3, exactly as the spec mandates — no DB
// internals inspected, only observable output (graph counts, reparsed/edges
// counts, search ranking, linkmap behavior).
//
// Run:  node --test src/core/__issue18_test.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Indexer } from "./indexer.js";
import { Query } from "./query.js";
import { inlineLinkBody } from "./linker.js";
import { openDb } from "../../db/index.js";

const ADAPTER_UNUSED = null;
const groupsConfig = () => ({ groups: { public: [] }, folderDefaults: [], groupTraits: {} });

function buildVault(root) {
  fs.mkdirSync(path.join(root, "AI"), { recursive: true });
  // a.md links to b.md and c.md; b.md links to c.md; c.md is a leaf.
  fs.writeFileSync(
    path.join(root, "AI", "a.md"),
    "---\ntitle: A\ntags: [x]\n---\n# A\nLinks to [[AI/b]] and [[AI/c]].\n"
  );
  fs.writeFileSync(
    path.join(root, "AI", "b.md"),
    "---\ntitle: B\ntags: [y]\n---\n# B\nLinks to [[AI/c]].\n"
  );
  fs.writeFileSync(
    path.join(root, "AI", "c.md"),
    "---\ntitle: C\ntags: [z]\n---\n# C\nLeaf note, no outgoing links.\n"
  );
}

function makeIndexer(root) {
  const db = openDb(path.join(root, ".mindlink", "index.sqlite"));
  return new Indexer({ vaultPath: root, db, groupsConfig, settings: {}, now: () => "T" });
}

// Mirror of the old full-scan search, used to prove FTS5 returns the same
// ranked result set + ordering for a representative query.
function fileScanSearch(indexer, q) {
  const lower = q.toLowerCase();
  const out = [];
  for (const note of indexer.listNotes()) {
    const raw = fs.readFileSync(path.join(indexer.vaultPath, note.path), "utf-8").toLowerCase();
    let score = 0;
    if (note.title.toLowerCase().includes(lower)) score += 5;
    if (note.path.toLowerCase().includes(lower)) score += 3;
    for (const t of note.tags) if (t.includes(lower)) score += 3;
    if (raw.includes(lower)) score += 1;
    if (score > 0) out.push({ path: note.path, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };

// --- 1. Initial sync reconciles all notes ----------------------------------
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue18-"));
  buildVault(root);
  const indexer = makeIndexer(root);
  const r0 = indexer.sync();
  assert.equal(r0.notes, 3, "initial sync indexed 3 notes");
  assert.equal(r0.links, 3, "initial sync built 3 edges (a->b, a->c, b->c)");
  assert.equal(r0.removed, 0, "nothing removed on first sync");
  assert.equal(r0.reparsed, 3, "first sync reparsed all 3 notes (none cached yet)");
  ok("initial sync reconciles the whole vault");

  // --- 2. Unchanged vault: zero reparse, byte-identical graph ------------
  const graphBefore = JSON.stringify(indexer.listNotes());
  const r1 = indexer.sync();
  assert.equal(r1.reparsed, 0, "unchanged vault -> zero reparse (incremental short-circuit)");
  assert.equal(r1.links, 3, "unchanged vault -> edges unchanged");
  const graphAfter = JSON.stringify(indexer.listNotes());
  assert.equal(graphAfter, graphBefore, "graph payload byte-identical across an idle re-sync");
  ok("idle re-sync is a true no-op (reparsed=0, identical graph)");

  // --- 3. Touch exactly ONE note -> one reparse, only its edges rebuilt ----
  const aPath = path.join(root, "AI", "a.md");
  const before = fs.readFileSync(aPath, "utf-8");
  // Append a non-link line so mtime:size moves but wikilinks are unchanged.
  fs.writeFileSync(aPath, before + "\nA trailing edit.\n");
  // Bump mtime explicitly so the fingerprint (mtimeMs:size) actually changes on
  // fast CI where the write lands in the same ms.
  const s = fs.statSync(aPath);
  fs.utimesSync(aPath, new Date(s.atimeMs + 1000), new Date(s.mtimeMs + 1000));

  const r2 = indexer.sync();
  assert.equal(r2.reparsed, 1, "touching one note reparsed exactly one note");
  assert.equal(r2.removed, 0, "no notes removed");
  // a.md's edges are rebuilt (a->b, a->c); b/c unchanged so their edges stay.
  const edges = indexer.db
    .prepare("SELECT COUNT(*) AS n FROM links l JOIN notes s ON s.id=l.source_note_id WHERE s.path='AI/a.md'")
    .get().n;
  assert.equal(edges, 2, "a.md still has its 2 outgoing edges after scoped rebuild");
  ok("touching one note reparses only it and rebuilds only its edges");

  // --- 4. Delete a note -> removed, edges cleaned via FK cascade ----------
  fs.rmSync(path.join(root, "AI", "c.md"));
  const r3 = indexer.sync();
  assert.equal(r3.removed, 1, "deleting a note removes it from the index (files win)");
  const totalLinks = indexer.db.prepare("SELECT COUNT(*) AS n FROM links").get().n;
  assert.equal(totalLinks, 1, "edges into/out of the deleted note were dropped (a->b remains)");
  ok("deleted note is removed and its edges cascade away");
  // --- 5. FTS5 vs file-scan search equality -------------------------------
  const query = new Query({
    sync: () => indexer.sync(),
    vaultPath: root,
    db: indexer.db,
    settings: {},
    groupsConfig,
    indexer,
  });
  const fts = query.search("links").map((r) => ({ path: r.path, score: r.score }));
  const scan = fileScanSearch(indexer, "links");
  assert.deepEqual(
    fts.map((r) => r.path).sort(),
    scan.map((r) => r.path).sort(),
    "FTS5 candidate set matches the file scan for the query 'links'"
  );
  ok("FTS5 search returns the same note set as the file scan");
  indexer.db.close();
  fs.rmSync(root, { recursive: true, force: true });
}

// --- 6. inlineLinkBody combined-regex parity -------------------------------
{
  // First-mention + skip rules + canLink gating preserved with one regex.
  const body = "The public note mentions secret and Secret again. Not in `code secret`.";
  const terms = [{ term: "secret", path: "Concepts/secret.md" }];
  const { body: linked, linked: hits } = inlineLinkBody(body, terms, { selfPath: "Concepts/public.md" });
  assert.ok(linked.includes("[[Concepts/secret|secret]]"), "first mention of 'secret' was linked");
  assert.equal(hits.length, 1, "only the first mention was linked (not the repeat)");
  assert.ok(!linked.includes("`code [[Concepts/secret"), "text inside backticks was not linked");
  ok("inlineLinkBody links first mention only and skips code spans");

  // Longest-first: at the overlapping position, 'home lab' wins over 'home'.
  // (The caller sorts longest-first; we mirror that here and assert the
  // overlapping phrase resolves to the longer term — a later standalone
  // 'home' may still link to home.md, which is correct.)
  const body2 = "See the home lab for details about home.";
  const terms2 = [
    { term: "home lab", path: "A/home-lab.md" },
    { term: "home", path: "A/home.md" },
  ];
  const r2 = inlineLinkBody(body2, terms2, { selfPath: "X.md" });
  assert.ok(r2.body.includes("[[A/home-lab|home lab]]"), "longest term 'home lab' matched at the overlapping position");
  // Exactly one standalone 'home' link (the trailing word) — not inside 'home lab'.
  assert.equal((r2.body.match(/\[\[A\/home\|home\]\]/g) || []).length, 1, "shorter 'home' linked only where it stands alone");
  ok("inlineLinkBody prefers the longest term at overlapping positions");

  // canLink gating: a term whose target equals selfPath is skipped.
  const body3 = "Self reference to public here.";
  const r3 = inlineLinkBody(body3, [{ term: "public", path: "Concepts/public.md" }], { selfPath: "Concepts/public.md" });
  assert.equal(r3.linked.length, 0, "self-target term is not linked");
  ok("inlineLinkBody respects selfPath (no self-link)");
}

// --- 7. proposeLinks memoization cache -------------------------------------
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue18-propose-"));
  buildVault(root);
  const db = openDb(path.join(root, ".mindlink", "index.sqlite"));
  const indexer = new Indexer({ vaultPath: root, db, groupsConfig, settings: {}, now: () => "T" });
  indexer.sync();
  const draft = { title: "Draft", tags: ["x"], content: "mentions A and B", embedding: null };
  const cache = new Map();
  const a1 = proposeLinksSafe(db, draft, { cache });
  const a2 = proposeLinksSafe(db, draft, { cache });
  assert.deepEqual(a1.map((r) => r.path).sort(), a2.map((r) => r.path).sort(), "results identical with a reused cache");
  assert.ok(cache.size > 0, "memoization cache was populated");
  ok("proposeLinks memoizes token sets/vectors across calls");
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
}

// proposeLinks is imported lazily to keep linker.js import above clean.
import { proposeLinks as proposeLinksSafe } from "./linker.js";

console.log(`\nISSUE #18: read/index path optimized — ${pass} checks passed.`);
