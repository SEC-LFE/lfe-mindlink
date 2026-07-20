// Issue #5 behavioral test: renderIndexLink must reproduce the exact inline
// bullet formatting previously duplicated in #folderIndexMarkdown and
// #addToMasterIndex. Run:  node src/core/__issue5_test.test.js
import assert from "node:assert/strict";
import { renderIndexLink } from "./vault/noteIO.js";
import { isWikilinkable, pathToWikilink } from "./vault/wikilink.js";

// --- Reference re-implementations of the ORIGINAL inline logic ---------------
// (what the two engine methods produced before the refactor.)
const origNoteBullet = (noteRel) =>
  isWikilinkable(noteRel) ? `- [[${pathToWikilink(noteRel)}]]` : `- \`${noteRel.split("/").pop()}\``;
const origFolderBullet = (childRel, d, willHaveIndex) =>
  willHaveIndex.has(childRel) ? `- [[${childRel}/index|${d}/]]` : `- \`${d}/\``;

// --- 1. Note link: wikilinkable path -----------------------------------------
{
  const rel = "AI/Security/zero-trust.md";
  assert.equal(renderIndexLink(rel), origNoteBullet(rel), "note (wikilinkable) bullet must match original");
  assert.equal(renderIndexLink(rel), "- [[AI/Security/zero-trust]]", "note bullet shape");
}

// --- 2. Note link: non-wikilinkable path (Next.js [id] route) ----------------
{
  const rel = "app/api/loans/[id]/note.md";
  assert.equal(renderIndexLink(rel), origNoteBullet(rel), "note (unwikilinkable) bullet must match original");
  assert.equal(renderIndexLink(rel), "- `note.md`", "unwikilinkable note falls back to plain text");
}

// --- 3. Subfolder link is folder-index-specific (NOT in the shared renderer) -
// Document the boundary: #folderIndexMarkdown's "## Folders" section still
// emits its own format; the shared renderer covers Notes/Files + master index.
{
  const childRel = "AI/Security";
  const d = "Security";
  const will = new Set(["AI/Security"]);
  const folderBullet = will.has(childRel) ? `- [[${childRel}/index|${d}/]]` : `- \`${d}/\``;
  assert.equal(folderBullet, "- [[AI/Security/index|Security/]]", "subfolder-with-index format (folder-specific)");
  const will2 = new Set(["AI/Other"]);
  const folderBullet2 = will2.has(childRel) ? `- [[${childRel}/index|${d}/]]` : `- \`${d}/\``;
  assert.equal(folderBullet2, "- `Drafts/`".replace("Drafts", d), "subfolder-without-index format (folder-specific)");
}

// --- 4. Master index link == folder note link (both use the shared renderer) --
{
  const rel = "Projects/roadmap.md";
  // #addToMasterIndex produced `- [[${pathToWikilink(rel)}]]`
  assert.equal(renderIndexLink(rel), `- [[${pathToWikilink(rel)}]]`, "master-index link uses the shared renderer");
}

// --- 5. indent option (extension hook, must not break default output) -------
{
  assert.equal(renderIndexLink("A/b.md", { indent: "  " }), "  - [[A/b]]", "indent prefix applied");
  assert.equal(renderIndexLink("A/b.md"), "- [[A/b]]", "default no indent matches master-index form");
}

console.log("ISSUE #5: renderIndexLink reproduces the shared note/file link formatting byte-for-byte.");
