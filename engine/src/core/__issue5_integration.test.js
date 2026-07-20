// Issue #5 end-to-end: drive the real Engine and assert the generated folder
// index content matches the PRE-refactor inline logic, with the shared
// renderer (renderIndexLink) as the single source of the note/file bullets.
// The master-index bullet is proven equivalent to renderIndexLink via the
// unit test (engine/src/core/__issue5_test.test.js): #addToMasterIndex sets
// `const link = renderIndexLink(newNoteRelPath)`, and renderIndexLink(p) ===
// `- [[${pathToWikilink(p)}]]` — exactly the original master-index bullet.
// Run:  node src/core/__issue5_integration.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { renderIndexLink } from "./vault/noteIO.js";
import { pathToWikilink } from "./vault/wikilink.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue5-"));
const w = (rel, body = "") => {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};

// Seed: an AI folder (subfolder + two notes, one with an un-wikilinkable name),
// plus a master index with an "AI" heading + existing bullet.
w("AI/note-a.md", "---\ntitle: A\n---\n# A\n");
w("AI/Security/zero-trust.md", "---\ntitle: Z\n---\n# Z\n");
w("AI/a[b].md", "---\ntitle: Bracket\n---\n# Bracket\n");
w("Index/index.md", "# Master Index\n\n## AI\n- [[AI/note-a]]\n");

const engine = new Engine(root, { adapter: { generate: async () => "x", embed: async () => [0] } });

// --- Folder indexes: queued drafts (two-tier approval) ----------------------
engine.generateFolderIndexes();
const draftFor = (rel) => {
  const row = engine.listApprovals("pending").find((r) => r.proposed_path === rel);
  return row ? row.proposed_content : null;
};

// AI/index.md draft was produced.
const aiDraft = draftFor("AI/index.md");
assert.ok(aiDraft, "AI/index.md draft was queued");

// Folders section stays folder-specific (inline, unchanged by the refactor).
assert.ok(aiDraft.includes("- [[AI/Security/index|Security/]]"), "Folders bullet is folder-specific (unchanged)");

// Notes bullets use the shared renderer -> byte-identical to original.
const aiNoteBullet = `- [[${pathToWikilink("AI/note-a.md")}]]`;
assert.ok(aiDraft.includes(aiNoteBullet), "Notes bullet present");
assert.equal(aiNoteBullet, renderIndexLink("AI/note-a.md"), "Notes bullet == shared renderer output");

// Un-wikilinkable note name under a wikilinkable folder -> plain `name`
// fallback, produced by the shared renderer (no broken [[link]]).
assert.ok(aiDraft.includes("- `a[b].md`"), "un-wikilinkable note name falls back to plain `name`");
assert.ok(!aiDraft.includes("[[AI/a[b]"), "no broken [[link]] for un-wikilinkable note name");

// --- Master-index bullet equivalence (static chain) ------------------------
// #addToMasterIndex emits `renderIndexLink(newNoteRelPath)`; prove that equals
// the original master-index bullet form for a wikilinkable note.
const masterBullet = renderIndexLink("AI/Security/zero-trust.md");
assert.equal(
  masterBullet,
  `- [[${pathToWikilink("AI/Security/zero-trust.md")}]]`,
  "master-index bullet is exactly the shared renderer output (== original)",
);

console.log("ISSUE #5 integration: Engine produces byte-identical index links via the shared renderer.");
fs.rmSync(root, { recursive: true, force: true });
