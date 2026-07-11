// Issue #6 behavioral test: groupsConfig() is memoized (mtime-validated) and
// invalidated on write, with link-group decisions unchanged. Run:
//   node src/core/__issue6_test.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Engine } from "./engine.js";
import { GROUPS_FILE, isAiRestricted } from "./groups.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue6-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);
mkdir("Index"); mkdir("AI");
w("Index/index.md", "# Index\n");
w("AI/a.md", "---\ntitle: A\n---\n# A\n");

// Count ONLY groupsConfig() reads of groups.md (parseNote also reads the file
// as a note — pre-existing, out of scope).
let reads = 0;
const origRead = fs.readFileSync;
fs.readFileSync = function (p, ...rest) {
  if (typeof p === "string" && p.endsWith(GROUPS_FILE) && new Error().stack.includes("groupsConfig")) reads++;
  return origRead.call(this, p, ...rest);
};

const engine = new Engine(root, { adapter: { generate: async () => "x", embed: async () => [0] } });
reads = 0;
engine.sync();
assert.equal(reads, 1, "cold sync() reads groups.md (via groupsConfig) exactly once (was 2)");

// --- 2. Caching: two calls in a row read the file once ---------------------
reads = 0;
const a = engine.groupsConfig();
const b = engine.groupsConfig();
assert.equal(reads, 0, "cached groupsConfig() reads the file zero additional times");
assert.strictEqual(a, b, "successive groupsConfig() returns the SAME cached object");

// --- 3. Behaviour unchanged: default config -> AI folder is public ---------
assert.equal(engine.noteGroup("AI/a.md"), "public", "default: AI note resolves to public");
assert.equal(isAiRestricted(engine.groupsConfig(), "public"), false, "public group not AI-restricted");

// --- 4. Invalidation on write: setFolderGroup makes AI private -------------
engine.setFolderGroup("AI", "private");
assert.equal(engine.noteGroup("AI/a.md"), "private", "after setFolderGroup, AI note is private (cache invalidated, not stale)");
// The new config is now cached: further reads are free (no re-read of the file).
reads = 0;
engine.groupsConfig();
engine.groupsConfig();
assert.equal(reads, 0, "after invalidation, the NEW config is cached (0 further reads)");

// --- 5. Mtime-based pickup of an EXTERNAL edit (no saveGroups call) --------
// Simulate another process editing groups.md: make AI hidden, bypass the API.
const hiddenCfg = [
  "---", "title: Link Groups", "tags: [groups]", "---", "",
  "# Link Groups", "",
  "## Groups", "- public", "- private", "- hidden", "",
  "## Folder groups", "- AI -> hidden", "",
].join("\n");
fs.writeFileSync(path.join(root, GROUPS_FILE), hiddenCfg.endsWith("\n") ? hiddenCfg : hiddenCfg + "\n");
// Bump mtime explicitly so the cache's mtime check is deterministic: a fast
// filesystem can write both this edit and the prior setFolderGroup() write in
// the same millisecond, leaving the cached config stale and the test flaky.
const p = path.join(root, GROUPS_FILE);
const t = (fs.statSync(p).mtimeMs + 1000) || (Date.now() + 1000);
fs.utimesSync(p, t / 1000, t / 1000);
const c = engine.groupsConfig();
assert.notStrictEqual(c, b, "external edit yields a NEW config object (mtime changed)");
assert.equal(engine.noteGroup("AI/a.md"), "hidden", "external edit to hidden is picked up via mtime (no explicit save)");

// --- 6. After invalidation, repeated reads stay cached ---------------------
reads = 0;
engine.groupsConfig();
engine.groupsConfig();
assert.equal(reads, 0, "cached reads after an external edit incur no further file reads");

console.log("ISSUE #6: groupsConfig() cached + invalidated on write; decisions unchanged.");
fs.rmSync(root, { recursive: true, force: true });
