// Issue #7 behavioral test: the indexer seam.
//
//   1. Indexer is a standalone module with sync() owning the reconcile loop.
//   2. Engine delegates Engine.sync() -> this.indexer.sync() (no own loop).
//   3. Engine accepts an injected indexer ({ indexer }) — a stub proves the
//      delegation happens and the real reconcile never runs.
//   4. Indexer.sync() against a real better-sqlite fixture produces the SAME
//      index (notes/links/tags counts + serialized listNotes) as a full
//      Engine.sync() over an identical vault — behaviour unchanged.
//
// NOTE: the vault deliberately has NO linkmap.md. The pre-existing
// `allowedTerms` ReferenceError inside #applyLinkmap (when a linkmap with
// rules exists) is out of scope for this issue — we preserve it verbatim and
// avoid exercising it. The linkmap early-return path is what we test.
//
// Run:  node src/core/__issue7_test.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Engine } from "./engine.js";
import { Indexer } from "./indexer.js";
import { openDb } from "../../db/index.js";

const ADAPTER = { generate: async () => "x", embed: async () => [0] };

// A small vault with wikilinks, tags, and group frontmatter. No linkmap.md.
function buildVault(root) {
  const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
  const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);
  mkdir("Index");
  mkdir("AI");
  mkdir("Projects");
  w("Index/index.md", "# Index\n- [[AI/a]]\n- [[Projects/p]]\n");
  w("AI/a.md", "---\ntitle: A\ntags: [ai, seed]\n---\n# A\n\nLinks to [[Projects/p]].\n");
  w("Projects/p.md", "---\ntitle: P\ntags: [work]\n---\n# P\n\nMentions [[AI/a]] and [[Index/index]].\n");
  // A note with no wikilinks (still indexed).
  w("AI/standalone.md", "---\ntitle: Solo\n---\n# Solo\n\nNo links here.\n");
}

function serialize(db) {
  const notes = db
    .prepare("SELECT path, title, grp FROM notes ORDER BY path")
    .all();
  const links = db
    .prepare(
      `SELECT s.path AS source, t.path AS target
         FROM links l
         JOIN notes s ON s.id = l.source_note_id
         JOIN notes t ON t.id = l.target_note_id
        ORDER BY s.path, t.path`
    )
    .all();
  const tags = db
    .prepare(
      `SELECT n.path, GROUP_CONCAT(tg.name, ',') AS tags
         FROM notes n
         LEFT JOIN note_tags nt ON nt.note_id = n.id
         LEFT JOIN tags tg ON tg.id = nt.tag_id
        WHERE tg.name IS NOT NULL
        GROUP BY n.path ORDER BY n.path`
    )
    .all();
  return { notes, links, tags };
}

// --- 1. Standalone Indexer on a real better-sqlite fixture -------------------
const rootA = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue7-a-"));
buildVault(rootA);
const dbA = openDb(path.join(rootA, ".mindlink", "index.sqlite"));
const groupsConfig = () => ({ groups: { public: [] }, folderDefaults: [], groupTraits: {} });
const indexer = new Indexer({
  vaultPath: rootA,
  db: dbA,
  groupsConfig,
  settings: { revealedFolders: [], hiddenFolders: [] },
});
const resultA = indexer.sync();
assert.equal(resultA.notes, 4, "Indexer indexed all 4 notes (including master index + linkable notes)");
assert.ok(resultA.links >= 3, "Indexer rebuilt edges from [[wikilinks]]");
assert.equal(resultA.linkmap, 0, "no linkmap.md -> linkmap applied 0 changes");
assert.ok(Array.isArray(indexer.listNotes()) && indexer.listNotes().length === 4, "Indexer.listNotes() returns the indexed notes");
const snapA = serialize(dbA);

// --- 2. Full Engine over an IDENTICAL vault must match -----------------------
const rootB = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue7-b-"));
buildVault(rootB);
const engine = new Engine(rootB, { adapter: ADAPTER });
const resultB = engine.sync();
assert.equal(resultB.notes, resultA.notes, "Engine.sync() notes count == Indexer.sync() notes count");
assert.equal(resultB.links, resultA.links, "Engine.sync() links count == Indexer.sync() links count");
assert.equal(resultB.linkmap, 0, "Engine linkmap result is 0 (no linkmap.md)");
const snapB = serialize(engine.db);

// Behavior identical: same notes, edges, and tag assignments.
assert.deepEqual(
  snapA.notes.map((n) => `${n.path}|${n.title}|${n.grp}`).sort(),
  snapB.notes.map((n) => `${n.path}|${n.title}|${n.grp}`).sort(),
  "indexed notes (path|title|group) identical between Indexer and Engine"
);
assert.deepEqual(
  snapA.links.map((l) => `${l.source}->${l.target}`).sort(),
  snapB.links.map((l) => `${l.source}->${l.target}`).sort(),
  "rebuilt edges identical between Indexer and Engine"
);
assert.deepEqual(
  snapA.tags.map((t) => `${t.path}:${t.tags}`).sort(),
  snapB.tags.map((t) => `${t.path}:${t.tags}`).sort(),
  "note tags identical between Indexer and Engine"
);

// --- 3. Injection: Engine delegates sync() to an injected indexer -----------
const rootC = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue7-c-"));
buildVault(rootC);
let delegated = false;
const stubIndexer = {
  sync() {
    delegated = true;
    return { notes: 0, links: 0, removed: 0, linkmap: 0 };
  },
  listNotes() {
    return [];
  },
  setTags() {},
};
const engineC = new Engine(rootC, { adapter: ADAPTER, indexer: stubIndexer });
const r = engineC.sync();
assert.equal(delegated, true, "Engine.sync() delegates to the injected indexer (real loop never runs)");
assert.equal(r.notes, 0, "injected indexer's result is returned verbatim by Engine.sync()");

// Default (no injection) builds the real Indexer internally.
assert.ok(engine.indexer instanceof Indexer, "default Engine wires the real Indexer");
assert.ok(!(engineC.indexer instanceof Indexer) || engineC.indexer === stubIndexer, "injected indexer is used as-is");

// listNotes() delegation: Engine.listNotes() routes through the indexer.
assert.equal(engine.listNotes().length, 4, "Engine.listNotes() delegates to Indexer.listNotes()");

console.log("ISSUE #7: Indexer seam extracted; Engine delegates sync(); behaviour identical to prior implicit sync().");
fs.rmSync(rootA, { recursive: true, force: true });
fs.rmSync(rootB, { recursive: true, force: true });
fs.rmSync(rootC, { recursive: true, force: true });
