// Reset controller behavior: enumerates mindlink-generated artifacts, removes
// them safely (validated allow-set), and wipes chosen notes (also validated).
// Mirrors the temp-vault pattern of the other core tests.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-reset-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("AI");
mkdir("Index");
mkdir("Notes");
// A generated folder index (carries the generator marker).
w("AI/index.md", `---\ngenerator: mindlink-folder-index\n---\n# AI\n- [[AI/a]]\n`);
// The master index (also generated, same marker).
w("Index/index.md", `---\ngenerator: mindlink-folder-index\n---\n# Index\n- [[AI/a]]\n`);
// A hand-written user note (NO marker) — must never appear in generated set.
w("AI/a.md", "---\ntitle: A\ntags: [ai]\n---\n# A\n\nThe first note.\n");
// Another user note.
w("Notes/b.md", "---\ntitle: B\n---\n# B\n\nsecond note.\n");
// linkmap.md (engine-owned rules).
w("linkmap.md", "- rag -> [[AI/a]]\n");

// Generate the .mindlink cache by syncing.
const engine = new Engine(root);
engine.sync();
assert.ok(fs.existsSync(path.join(root, ".mindlink", "index.sqlite")), "sync created the cache");

// --- 1. candidates enumerates generated artifacts, never user notes --------
const { generated, notes } = engine.listResetCandidates();
const genRel = new Set(generated.map((g) => g.relPath));
assert.ok(genRel.has("AI/index.md"), "folder index detected as generated");
assert.ok(genRel.has("Index/index.md"), "master index detected as generated");
assert.ok(genRel.has("linkmap.md"), "linkmap detected as generated");
// The .mindlink cache is NOT a candidate — it's rebuilt by sync() and deleting
// the live DB file would corrupt the open connection.
assert.equal(genRel.has(".mindlink/index.sqlite"), false, "cache is NOT a deletable candidate (self-healing)");
assert.equal(genRel.has("AI/a.md"), false, "user note NOT in generated set");
assert.equal(genRel.has("Notes/b.md"), false, "user note NOT in generated set");
// notes allow-set covers every real .md note (linkmap.md is a .md too, so it
// legitimately appears here — the engine validates wipe targets against this
// set, and the UI only offers actual notes).
assert.ok(Array.isArray(notes) && notes.length >= 3, "notes allow-set has all .md files");
assert.ok(notes.includes("AI/a.md") && notes.includes("Notes/b.md"), "user notes in wipe allow-set");
assert.ok(notes.includes("linkmap.md"), "linkmap.md is a real .md and thus wipeable (UI filters it out)");

// --- 2. resetGenerated removes only what was asked, validates the allow-set --
const r1 = engine.resetGenerated(["AI/index.md", "linkmap.md"]);
assert.deepEqual(r1.removed.sort(), ["AI/index.md", "linkmap.md"], "removed the two chosen generated files");
assert.ok(!fs.existsSync(path.join(root, "AI/index.md")), "folder index deleted");
assert.ok(!fs.existsSync(path.join(root, "linkmap.md")), "linkmap deleted");
assert.ok(fs.existsSync(path.join(root, "Index/index.md")), "unselected master index untouched");
assert.ok(fs.existsSync(path.join(root, "AI/a.md")), "user note untouched by reset");

// Refusing a non-generated path must throw (never delete arbitrary files).
assert.throws(() => engine.resetGenerated(["AI/a.md"]), /Not a generated file/);

// --- 3. wipeNotes removes chosen notes, validates against the note set ------
const r2 = engine.wipeNotes(["Notes/b.md"]);
assert.deepEqual(r2.removed, ["Notes/b.md"], "wiped the chosen note");
assert.ok(!fs.existsSync(path.join(root, "Notes/b.md")), "note deleted from disk");
assert.ok(fs.existsSync(path.join(root, "AI/a.md")), "other note untouched");

// Refusing a non-note path (not a .md / not in the vault) must throw.
assert.throws(() => engine.wipeNotes(["not-a-note.txt"]), /Not a vault note/);
assert.throws(() => engine.wipeNotes(["AI/ghost.md"]), /Not a vault note/);

// --- 4. after reset, the graph no longer references deleted generated notes -
// (Index/index.md still exists, so its links remain; deleting it drops it)
const r3 = engine.resetGenerated(["Index/index.md"]);
const reloaded = new Engine(root);
const g = reloaded.getGraph();
assert.equal(g.notes.find((n) => n.path === "Index/index.md"), undefined, "master index no longer indexed after reset+sync");
// The cache file is preserved (rebuilt by sync, never deleted live).
assert.ok(fs.existsSync(path.join(root, ".mindlink", "index.sqlite")), "cache file preserved after generated reset");

// --- 5. wipeEntireVault clears all notes + cache, leaves the vault usable ---
const r4 = engine.wipeEntireVault();
assert.ok(r4.removed.includes("AI/a.md"), "last note removed by full wipe");
assert.ok(!fs.existsSync(path.join(root, "AI/a.md")), "AI/a.md deleted from disk");
// The SQLite cache file is preserved (rebuilt by sync, not deleted live) — the
// point is the vault content is gone, not the index file itself.
assert.ok(fs.existsSync(path.join(root, ".mindlink", "index.sqlite")), "cache file preserved (rebuilt by sync)");
// Engine still boots on the now-empty vault (files win => empty graph).
const reloaded2 = new Engine(root);
assert.equal(reloaded2.getGraph().notes.length, 0, "vault is empty but engine still functional");
assert.ok(fs.existsSync(root), "vault directory still present (nothing outside it touched)");

console.log("RESET: candidates enumerated, generated removal + note wipe both validated and safe.");
fs.rmSync(root, { recursive: true, force: true });
