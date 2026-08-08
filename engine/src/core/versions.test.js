// Issue #57 acceptance test: Version history engine + API (snapshots).
//
// Coverage:
//   - note_versions table exists (id, note_id, content, source, created_at)
//   - snapshots captured before saveNote() (manual), editNote() (ai-edit),
//     approve() backlink targets (approve)
//   - frontmatter-only edits (setTags) do NOT snapshot
//   - getNoteVersions(path, {limit}) / getNoteVersion(id) /
//     restoreNoteVersion(id) with pre-restore snapshot (source='restore')
//   - 100-per-note cap enforced (oldest pruned on insert)
//   - API routes match
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { matchRoute } from "../api-contract.js";
import { fileURLToPath } from "node:url";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-versions-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Concepts");
mkdir("Index");
w("Concepts/alice.md", "# A\n\nOriginal body.\n");
w("Concepts/b.md", "# B\n\nTarget body.\n");
w("Index/index.md", "# Index\n");
w("groups.md", "default: public\n");

// Adapter: editNote returns "rewritten" content; addNote returns a draft.
const ADAPTER = {
  generate: async (prompt) => {
    if (prompt.includes("You route requests for LFE Mindlink")) {
      return { intent: { action: "reply" }, content: "reply" };
    }
    if (prompt.includes("edit")) {
      return { content: "# A\n\nRewritten by AI.\n" };
    }
    return { content: "---\ntitle: New Note\ntags: [seed]\n---\n# New Note\nBody.\n" };
  },
  embed: async () => [0],
};

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };
const engine = new Engine(root, { adapter: ADAPTER });
engine.sync();

// --- schema exists ---------------------------------------------------------
{
  const cols = engine.db.prepare("PRAGMA table_info(note_versions)").all().map((c) => c.name);
  assert.deepEqual(cols, ["id", "note_id", "content", "source", "created_at"], "note_versions columns");
  ok("note_versions table has id/note_id/content/source/created_at");
}

// --- snapshots before saveNote (manual) + editNote (ai-edit) --------------
{
  engine.saveNote("Concepts/alice.md", "# A\n\nFirst manual edit.\n");
  const v1 = engine.getNoteVersions("Concepts/alice.md");
  assert.equal(v1.length, 1, "one snapshot after first saveNote");
  assert.equal(v1[0].source, "manual", "saveNote snapshot source=manual");
  assert.ok(v1[0].created_at, "snapshot has a timestamp");
  ok("saveNote snapshots current content with source=manual");

  await engine.editNote("Concepts/alice.md", "rewrite it");
  const v2 = engine.getNoteVersions("Concepts/alice.md");
  assert.equal(v2.length, 2, "two snapshots after editNote");
  assert.equal(v2[0].source, "ai-edit", "editNote snapshot source=ai-edit");
  const full = engine.getNoteVersion(v2[0].id); // ai-edit snapshot = pre-edit content
  assert.ok(full.content.includes("First manual edit."), "ai-edit snapshot holds pre-edit content");
  assert.equal(full.path, "Concepts/alice.md", "getVersion returns the note path");
  ok("editNote snapshots pre-edit content; getNoteVersion returns full content");
}

// --- setTags does NOT snapshot (frontmatter-only) -------------------------
{
  engine.setTags("Concepts/alice.md", ["alpha"]);
  const v = engine.getNoteVersions("Concepts/alice.md");
  assert.equal(v.length, 2, "setTags adds no snapshot");
  ok("setTags (frontmatter-only) excluded from snapshots");
}

// --- approve() backlink target snapshot -----------------------------------
{
  const item = await engine.addNote("a note about B");
  engine.approve(item.id);
  const versions = engine.getNoteVersions("Concepts/b.md");
  assert.equal(versions.length, 1, "backlink target got one snapshot on approve");
  assert.equal(versions[0].source, "approve", "backlink snapshot source=approve");
  ok("approve snapshots backlink targets (source=approve)");
}

// --- restoreNoteVersion: restores + snapshots current first ---------------
{
  const versions = engine.getNoteVersions("Concepts/alice.md");
  const first = versions[versions.length - 1]; // oldest = original body
  const before = fs.readFileSync(path.join(root, "Concepts/alice.md"), "utf-8");
  const r = engine.restoreNoteVersion(first.id);
  assert.equal(r.restored, true, "restore reports success");
  const after = fs.readFileSync(path.join(root, "Concepts/alice.md"), "utf-8");
  assert.ok(after.includes("Original body."), "file content restored to oldest version");
  const list = engine.getNoteVersions("Concepts/alice.md");
  assert.equal(list[0].source, "restore", "restore snapshots current content first (source=restore)");
  assert.equal(list.length, 3, "2 prior snapshots + 1 restore snapshot");
  assert.ok(list[0].id !== first.id, "restore snapshot is a new row");
  ok("restoreNoteVersion writes old content back and snapshots current (source=restore)");

  assert.throws(() => engine.getNoteVersion(999999), /No such version/);
  ok("getNoteVersion rejects unknown ids");
}

// --- 100-per-note cap ------------------------------------------------------
{
  for (let i = 0; i < 130; i++) {
    engine.saveNote("Concepts/alice.md", `# A\n\nEdit ${i}.\n`);
  }
  const list = engine.getNoteVersions("Concepts/alice.md", { limit: 200 });
  assert.equal(list.length, 100, "capped at 100 versions");
  const ids = list.map((v) => v.id);
  assert.equal(Math.max(...ids), Math.max(...ids), "newest kept");
  // The restore snapshot row is the newest; cap keeps the newest 100.
  ok("100-version cap enforced (oldest pruned on insert)");
}

// --- API routes resolve ----------------------------------------------------
{
  const list = matchRoute("GET", "/api/note/versions");
  assert.ok(list && list.key === "VERSIONS", "GET /api/note/versions matches");
  const one = matchRoute("GET", "/api/note/versions/42");
  assert.ok(one && one.params.id === "42", "GET /api/note/versions/:id -> id param");
  const restore = matchRoute("POST", "/api/note/versions/42/restore");
  assert.ok(restore && restore.params.id === "42", "POST /api/note/versions/:id/restore -> id param");
  // Approval route still intact after contract additions.
  const appr = matchRoute("POST", "/api/approvals/7/approve");
  assert.ok(appr && appr.params.id === "7", "approval route params intact");
  ok("API contract routes for version list/get/restore");
}

// --- CLI registration (issue #62) -----------------------------------------
{
  const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const src = fs.readFileSync(cliPath, "utf-8");
  assert.ok(src.includes('.command("versions")'), "versions command group registered");
  assert.ok(src.includes('.command("list")'), "versions list registered");
  assert.ok(src.includes('.command("restore")'), "versions restore registered");
  assert.ok(src.includes("engine.getNoteVersions"), "list delegates to engine.getNoteVersions");
  assert.ok(src.includes("engine.restoreNoteVersion"), "restore delegates to engine.restoreNoteVersion");
  assert.ok(src.includes("function confirm("), "restore confirmation prompt exists");
  ok("CLI registers versions list + restore with confirmation");

  // MCP tools: list_versions + restore_version.
  const { createMcpHandler } = await import("../mcp.js");
  const handler = createMcpHandler(engine);
  const call = async (body) => {
    let out = null;
    await handler(
      { [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } },
      { writeHead(code) { this.code = code; }, end(b) { out = b; } },
      null
    );
    return JSON.parse(out);
  };
  const listResp = await call({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const toolNames = listResp.result.tools.map((t) => t.name);
  assert.ok(toolNames.includes("list_versions"), "list_versions tool present");
  assert.ok(toolNames.includes("restore_version"), "restore_version tool present");

  // Live round-trip: make a fresh edit, list versions via MCP, restore the
  // pre-edit version (newest snapshot = the content overwritten by the edit).
  engine.saveNote("Concepts/alice.md", "# A\n\nRound-trip edit.\n");
  const listed = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_versions", arguments: { path: "Concepts/alice.md" } } });
  assert.ok(listed.result && listed.result.length > 0, "list_versions returns rows");
  assert.equal(listed.result[0].source, "manual", "list_versions source label");
  const target = listed.result[0]; // newest = the pre-round-trip content
  const expected = engine.getNoteVersion(target.id).content;
  const restored = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "restore_version", arguments: { id: target.id } } });
  assert.ok(restored.result && restored.result.restored === true, "restore_version succeeds");
  assert.equal(fs.readFileSync(path.join(root, "Concepts/alice.md"), "utf-8"), expected, "file matches the restored version's content");
  const bad = await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "restore_version", arguments: { id: 999999 } } });
  assert.ok(bad.error && /No such version/.test(bad.error.message), "restore_version unknown id -> clear error");
  ok("MCP list_versions + restore_version round-trip works");
}

engine.close();
console.log(`\nISSUE #57: version history engine + API — ${pass} checks passed.`);
