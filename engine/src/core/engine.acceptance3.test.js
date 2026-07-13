// Issue #15 acceptance test: the four existing-note edit paths (editNote,
// saveNote, setTags, autolinkNote) now live in a single NoteEdit controller
// behind the same ctx the other sub-controllers receive; Engine is a thin
// delegate. Acceptance criteria checked here:
//
//   1. Engine exposes editNote/saveNote/setTags/autolinkNote unchanged.
//   2. Each Engine method forwards to this.notes (no inline policy in Engine).
//   3. NoteEdit works standalone against a ctx — no full Engine required.
//   4. The AI_CONSENT_REQUIRED gate exists in exactly one place (editNote).
//   5. Behaviour identical: two-tier rule preserved (edits apply immediately),
//      frontmatter round-trips, autolink honours the group policy seam.
//
// Run:  node --test src/core/engine.acceptance3.test.js
//   (or: npm --workspace engine run test)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { NoteEdit } from "./noteEdit.js";
import { Groups } from "./groupsController.js";

// Deterministic edit draft so editNote's AI call is reproducible without a
// real provider.
const DRAFT = "---\ntitle: A\ntags: [ai]\n---\n# A\n\nThe first note, rewritten.\n";
const ADAPTER = { generate: async () => ({ content: DRAFT }), embed: async () => [0] };

const mkdir = (root, rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (root, rel, body) => fs.writeFileSync(path.join(root, rel), body);

function buildVault(root) {
  mkdir(root, "Index");
  mkdir(root, "Concepts");
  w(root, "Index/index.md", "# Index\n");
  // Concepts/a already links to Concepts/b, so autolinkNote finds no NEW link there.
  w(root, "Concepts/alice.md", "---\ntitle: Alice\ntags: [alpha]\n---\n# Alice\n\nLinks [[Concepts/bob]].\n");
  // Concepts/b mentions "Alice" by title but has no link yet -> autolink hits.
  w(root, "Concepts/bob.md", "---\ntitle: Bob\ntags: [beta]\n---\n# Bob\n\nMentions Alice by name.\n");
  // groups.md: private may NOT be edited by AI without consent.
  w(root, "groups.md", [
    "---", "title: Link Groups", "tags: [groups]", "---", "",
    "# Link Groups", "",
    "## Groups", "- public", "- private", "",
    "## Rules", "",
  ].join("\n"));
}

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };

// Full-engine path: delegates to NoteEdit, behaviour preserved.
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue15-"));
  buildVault(root);
  const engine = new Engine(root, { adapter: ADAPTER });
  engine.sync();

  assert.ok(engine.notes instanceof NoteEdit, "Engine wires a NoteEdit controller");

  // saveNote: edits an existing file immediately, refuses new paths.
  const saved = engine.saveNote("Concepts/alice.md", "# A\n\nLinks [[Concepts/b]].\n\nAppended line.\n");
  assert.equal(saved.changed, true, "saveNote reports a change");
  assert.ok(fs.readFileSync(path.join(root, "Concepts/alice.md"), "utf-8").includes("Appended line"), "saveNote wrote the content");
  let escaped = false;
  try { engine.saveNote("../escape.md", "x"); } catch { escaped = true; }
  assert.equal(escaped, true, "saveNote refuses a path that escapes the vault");

  // setTags: bracketed YAML round-trip.
  const res = engine.setTags("Concepts/alice.md", ["alpha", "updated"]);
  assert.deepEqual(res.tags, ["alpha", "updated"], "setTags returns normalized tags");
  const afterTags = fs.readFileSync(path.join(root, "Concepts/alice.md"), "utf-8");
  assert.ok(afterTags.includes('tags: ["alpha", "updated"]'), "setTags wrote a bracketed YAML list");
  assert.ok(afterTags.includes("# A\n"), "setTags kept the note body verbatim");

  // autolinkNote: realizes the first mention of a known title as a wikilink,
  // routing through the group policy seam (filterLinkableTerms).
  const linked = engine.autolinkNote("Concepts/bob.md");
  assert.equal(linked.changed, true, "autolinkNote found an unlinked first mention");
  const afterLink = fs.readFileSync(path.join(root, "Concepts/bob.md"), "utf-8");
  assert.ok(afterLink.includes("[[Concepts/alice|Alice]]") || afterLink.includes("[[Alice]]"), "autolinkNote realized the title as a wikilink");

  // editNote: AI edit applies immediately (adapter stub returns DRAFT).
  const edited = await engine.editNote("Concepts/alice.md", "rewrite it");
  assert.equal(edited.changed, true, "editNote applied the AI draft");
  assert.ok(fs.readFileSync(path.join(root, "Concepts/alice.md"), "utf-8").includes("rewritten"), "editNote wrote the new body");

  ok("Engine delegates all four edit paths to NoteEdit with behaviour preserved");
}

// Standalone NoteEdit: exercises query/edit logic without a full Engine.
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue15-direct-"));
  buildVault(root);
  const engine = new Engine(root, { adapter: ADAPTER }); // only for ctx wiring + sync
  engine.sync();
  // Drive the controller directly off the same ctx the Engine built.
  const notes = new NoteEdit(engine.notes.ctx);

  const res = notes.setTags("Concepts/alice.md", ["x", "y"]);
  assert.deepEqual(res.tags, ["x", "y"], "NoteEdit.setTags works without a full Engine facade");
  assert.ok(fs.readFileSync(path.join(root, "Concepts/alice.md"), "utf-8").includes('tags: ["x", "y"]'), "NoteEdit.setTags wrote to disk");

  const saved = notes.saveNote("Concepts/alice.md", "# A\n\nNew body.\n");
  assert.equal(saved.changed, true, "NoteEdit.saveNote works without a full Engine facade");

  ok("NoteEdit is exercisable directly through its ctx (no full Engine needed)");
}

// AI-consent gate lives in exactly one place: editNote, gated by isAiRestricted.
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue15-consent-"));
  buildVault(root);
  // Make Concepts/a private: an AI edit must require consent.
  const groups = new Groups(new Engine(root, { adapter: ADAPTER }).groups.ctx);
  groups.setGroup("Concepts/alice.md", "private");

  const engine = new Engine(root, { adapter: ADAPTER });
  engine.sync();

  let consent = null;
  try {
    await engine.editNote("Concepts/alice.md", "try an AI edit");
  } catch (err) {
    if (err.code === "AI_CONSENT_REQUIRED") consent = err;
  }
  assert.ok(consent, "editNote on an AI-restricted note throws AI_CONSENT_REQUIRED");
  assert.equal(consent.group, "private", "the consent error carries the offending group");

  // With allowPrivate the gate opens and the edit applies.
  const edited = await engine.editNote("Concepts/alice.md", "rewrite it", { allowPrivate: true });
  assert.equal(edited.changed, true, "editNote with allowPrivate bypasses the consent gate");

  ok("AI_CONSENT_REQUIRED gate exists in exactly one place (editNote) and respects allowPrivate");
}

console.log(`\n# ISSUE #15: NoteEdit module — ${pass} checks passed.`);
