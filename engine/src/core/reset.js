// reset.js — the Reset controller (issue: reset button).
//
// Owns the "what did Mindlink generate, and how do we safely remove it" logic.
// Two distinct, separately-confirmed operations:
//   - resetGenerated(paths): delete ONLY mindlink-owned artifacts — per-folder
//     index.md files (frontmatter `generator:` marker), the master
//     Index/index.md, linkmap.md, and the .mindlink SQLite cache. User-written
//     and AI-generated notes are NEVER in this set.
//   - wipeNotes(paths): delete actual .md notes the user selected. This is the
//     danger action and is gated behind its own confirmation in the interface.
//
// Safety contract: every deletion is validated against an allow-set derived
// from walking the vault — never trusts a raw user path. The resolved absolute
// path is asserted to stay inside vaultPath (defense against traversal).
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { listMarkdownFiles } from "./vault/walk.js";
import { GROUPS_FILE } from "./groups.js";
import { absInsideVault } from "./noteMutation.js";

// Frontmatter markers that identify a file the engine generated (and may
// regenerate). Mirrors the set in folderIndexer.js / approvalQueue.js.
const GENERATOR_MARKERS = new Set(["mindlink-folder-index", "vaultmind-folder-index"]);
const MASTER_INDEX = "Index/index.md";
const LINKMAP_FILE = "linkmap.md";

function absInside(vaultPath, relPath) {
  const abs = path.resolve(vaultPath, relPath);
  if (!absInsideVault(vaultPath, relPath)) {
    throw new Error(`Refusing to touch path outside the vault: ${relPath}`);
  }
  return abs;
}

function frontmatterGenerator(relPath, abs) {
  let raw;
  try {
    raw = fs.readFileSync(abs, "utf-8");
  } catch {
    return null;
  }
  try {
    const { data } = matter(raw);
    const gen = data?.generator;
    return typeof gen === "string" ? gen : null;
  } catch {
    return null;
  }
}

/**
 * Enumerate what the engine is allowed to delete.
 * @returns {{ generated: Array<{relPath, kind}>, notes: string[] }}
 *   - generated: mindlink-owned artifacts (folder/master indexes, linkmap)
 *   - notes: every real .md note (the danger allow-set for wipeNotes)
 * The .mindlink SQLite cache is deliberately NOT listed: it is rebuilt by
 * sync() and deleting the live file under the open DB handle corrupts it.
 */
export function listCandidates(vaultPath) {
  const generated = [];
  for (const rel of listMarkdownFiles(vaultPath)) {
    if (rel === MASTER_INDEX) {
      generated.push({ relPath: rel, kind: "master-index" });
      continue;
    }
    const gen = frontmatterGenerator(rel, path.join(vaultPath, rel));
    if (gen && GENERATOR_MARKERS.has(gen)) {
      generated.push({ relPath: rel, kind: "folder-index" });
    }
  }
  const linkmapAbs = path.join(vaultPath, LINKMAP_FILE);
  if (fs.existsSync(linkmapAbs)) {
    generated.push({ relPath: LINKMAP_FILE, kind: "linkmap" });
  }
  const notes = listMarkdownFiles(vaultPath);
  return { generated, notes };
}

/** Allow-set of generated relPaths (for validating a reset request). */
export function generatedAllowSet(vaultPath) {
  return new Set(listCandidates(vaultPath).generated.map((g) => g.relPath));
}

/**
 * Delete the chosen mindlink-owned artifacts. `relPaths` is validated against
 * the generated allow-set; anything not generated is refused (never deletes a
 * user/AI note). The .mindlink cache is never in the allow-set, so the live
 * DB file can't be deleted (would corrupt the open connection). Returns the
 * list of paths actually removed.
 */
export function removeGenerated(vaultPath, relPaths) {
  const allow = generatedAllowSet(vaultPath);
  const removed = [];
  for (const rel of relPaths ?? []) {
    if (rel.startsWith(".mindlink/")) {
      throw new Error(`Refusing to reset the engine cache: ${rel}`);
    }
    if (!allow.has(rel)) {
      throw new Error(`Not a generated file, refusing to reset: ${rel}`);
    }
    const abs = absInside(vaultPath, rel);
    if (!fs.existsSync(abs)) continue;
    fs.rmSync(abs, { recursive: false, force: true });
    removed.push(rel);
  }
  return removed;
}


/**
 * Delete the chosen .md notes (the danger action). `relPaths` is validated
 * against the live note set; anything not a real vault note is refused.
 * Returns the list of paths actually removed.
 */
export function removeNotes(vaultPath, relPaths) {
  const allow = new Set(listMarkdownFiles(vaultPath));
  const removed = [];
  for (const rel of relPaths ?? []) {
    if (!allow.has(rel)) {
      throw new Error(`Not a vault note, refusing to wipe: ${rel}`);
    }
    const abs = absInside(vaultPath, rel);
    if (!fs.existsSync(abs)) continue;
    fs.rmSync(abs, { recursive: false, force: true });
    removed.push(rel);
  }
  return removed;
}
/**
 * Delete EVERY mindlink-managed file in the vault: all .md notes (user + AI +
 * generated indexes + linkmap.md). Deliberately PRESERVES .mindlink/settings.json,
 * groups.md, and the SQLite cache file — these are config/the index and the
 * engine self-heals (groups.md regenerates defaults, the cache is rebuilt by
 * sync()). Non-.md assets (images, PDFs) are left alone. Every deletion is
 * container-checked by absInside (nothing outside the vault is ever touched),
 * so the project/system source is never at risk.
 */
export function wipeEntireVault(vaultPath) {
  const removed = [];
  for (const rel of listMarkdownFiles(vaultPath)) {
    if (rel === GROUPS_FILE) continue; // preserve group policy across reset
    const abs = absInside(vaultPath, rel);
    if (fs.existsSync(abs)) {
      fs.rmSync(abs, { recursive: false, force: true });
      removed.push(rel);
    }
  }
  return removed;
}

export class Reset {
  constructor(ctx) {
    this.ctx = ctx;
  }
  get vaultPath() {
    return this.ctx.vaultPath;
  }
  listCandidates() {
    return listCandidates(this.vaultPath);
  }
  resetGenerated(relPaths) {
    const removed = removeGenerated(this.vaultPath, relPaths);
    // Re-index so dropped files/edges disappear from the graph.
    this.ctx.sync();
    return { removed };
  }
  wipeEntireVault() {
    const removed = wipeEntireVault(this.vaultPath);
    // Rebuild the (now empty) index so the graph reflects the clean slate.
    this.ctx.sync();
    return { removed };
  }
  wipeNotes(relPaths) {
    const removed = removeNotes(this.vaultPath, relPaths);
    this.ctx.sync();
    return { removed };
  }
}
