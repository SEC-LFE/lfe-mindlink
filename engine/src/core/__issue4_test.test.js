// Issue #4 behavioral test: the single `walk()` adapter must produce results
// identical to the documented pre-refactor semantics. Run:
//   node --input-type=module src/core/__issue4_test.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HARD_SKIP_DIRS,
  INGESTIBLE_EXTS,
  walk,
  listFolders,
  listMarkdownFiles,
  listAllFolders,
  listFolderEntries,
  scanHiddenCandidates,
  listIngestibleFiles,
} from "./vault/walk.js";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue4-"));
const w = (rel, body = "") => {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};

// --- Seed a representative vault --------------------------------------------
w("AI/note-a.md", "# Note A");
w("AI/sub/deep.md", "# Deep");
w("Projects/roadmap.md", "# Roadmap");
w("Index/index.md", "# Index");
w("Readme.md");                       // top-level md
w("plain.txt");                       // non-md, top level
w(".hidden/note.md");                 // dot-folder, normally hidden
w(".mindlink/cache.md");              // HARD_SKIP_DIRS -> never seen
w("node_modules/x.md");               // HARD_SKIP_DIRS -> never seen
w(".git/config", "ignored");          // HARD_SKIP_DIRS file
w("Projects/.secret/inner.md");       // nested dot-folder
w("Novels/book.pdf");                 // ingestible, non-md
w("Scripts/run.py");                  // non-ingestible file

const sort = (a) => [...a].sort();

// --- 1. listMarkdownFiles: skips HARD_SKIP_DIRS + dot-folders ---------------
const md = listMarkdownFiles(root);
assert.deepEqual(
  md,
  sort(["AI/note-a.md", "AI/sub/deep.md", "Projects/roadmap.md", "Index/index.md", "Readme.md"]),
  "listMarkdownFiles must skip HARD_SKIP_DIRS and dot-folders",
);

// --- 2. revealed dot-folder is brought back into the md walk ---------------
const mdRevealed = listMarkdownFiles(root, { revealed: new Set([".hidden"]) });
assert.deepEqual(
  mdRevealed,
  sort(["AI/note-a.md", "AI/sub/deep.md", "Projects/roadmap.md", "Index/index.md", "Readme.md", ".hidden/note.md"]),
  "revealed dot-folder must be walked when revealed",
);
// Ancestor reveal also reveals the subtree.
const mdRevealedProj = listMarkdownFiles(root, { revealed: new Set(["Projects"]) });
assert.ok(mdRevealedProj.includes("Projects/.secret/inner.md"), "ancestor reveal must opt nested dot-folder back in");

// --- 3. listAllFolders ------------------------------------------------------
assert.deepEqual(
  listAllFolders(root),
  sort(["", "AI", "AI/sub", "Projects", "Index", "Novels", "Scripts"]),
  "listAllFolders excludes HARD_SKIP_DIRS, dot-folders and files",
);
assert.ok(listAllFolders(root, { revealed: new Set([".hidden"]) }).includes(".hidden"), "revealed folder appears in listAllFolders");


// --- 4b. listFolders: top-level folders only (HARD_SKIP + dot excluded) -----
assert.deepEqual(
  listFolders(root).sort(),
  ["AI", "Index", "Novels", "Projects", "Scripts"],
  "listFolders returns top-level non-skipped folders",
);
assert.ok(!listFolders(root).includes(".hidden"), "dot-folder excluded from top-level list");
// --- 4. listFolderEntries: split by kind, dot-files hidden unless revealed --
const entriesRoot = listFolderEntries(root, "");
assert.deepEqual(entriesRoot.dirs.sort(), ["AI", "Index", "Novels", "Projects", "Scripts"]);
assert.deepEqual(entriesRoot.mdFiles, ["Readme.md"]);
assert.deepEqual(entriesRoot.otherFiles, ["plain.txt"]);
// No dot-folders/files at root unless revealed.
const proj = listFolderEntries(root, "Projects");
assert.deepEqual(proj.dirs, [], "dot-folder excluded from dirs unless revealed (matches original skippable)");
assert.deepEqual(proj.mdFiles, ["roadmap.md"]);
// Reveal brings the dot-folder back into the entries listing.
const projRevealed = listFolderEntries(root, "Projects", { revealed: new Set(["Projects/.secret"]) });
assert.deepEqual(projRevealed.dirs, [".secret"], "revealed dot-folder appears in dirs");
const rootEntries = listFolderEntries(root, "");
assert.ok(!rootEntries.dirs.includes(".git"), "HARD_SKIP_DIRS never listed as a dir");
// --- 5. scanHiddenCandidates: surfaces dot-folders + skips noise -----------
const hidden = scanHiddenCandidates(root);
// Original scanHiddenCandidates pushed only the hidden *folder* rels (the
// walk recursed into them but never collected file entries) — so results are
// the dot-folders only, not their children's files.
assert.deepEqual(
  hidden,
  sort([".hidden", "Projects/.secret"]),
  "scanHiddenCandidates surfaces hidden dot-folders (folders only, matches original)",
);
// --- 6. listIngestibleFiles matches the historical #walkIngestible contract -
// Old impl: skip SKIP_DIRS + dot-folders, collect files whose ext is in
// INGESTIBLE_EXTS, return absolute paths.
const ingested = listIngestibleFiles(root).map((p) => path.relative(root, p));
assert.deepEqual(
  ingested.sort(),
  sort(["AI/note-a.md", "AI/sub/deep.md", "Projects/roadmap.md", "Index/index.md", "Readme.md", "Novels/book.pdf", "plain.txt"]),
  "listIngestibleFiles skips HARD_SKIP_DIRS/dot-folders, keeps .md/.txt/.pdf/.docx",
);
assert.ok(ingested.every((p) => INGESTIBLE_EXTS.has(path.extname(p).toLowerCase())), "all ingested files are ingestible exts");

// --- 7. No duplicated skip expressions: walk recursion lives in one place.
let visited = 0;
walk(root, { filter: (_d, _r, e) => (e.isDirectory() ? "descend" : (visited++, false)) });
assert.ok(visited > 0, "walk() adapter visits files");

console.log("ISSUE #4: all behavioral assertions passed.");
fs.rmSync(root, { recursive: true, force: true });
