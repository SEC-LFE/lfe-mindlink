// Filesystem traversal for the vault. The vault's .md files are always the
// source of truth (see schema.sql header and plan Section 7 "metadata drift").
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Never indexable/revealable, regardless of the "reveal hidden folders"
// toggle — this is noise or outright dangerous to treat as vault content,
// not a hidden folder a user might legitimately want to un-hide.
export const HARD_SKIP_DIRS = new Set([
  ".mindlink", ".vaultmind", ".git", "node_modules",
  // Linux system dirs (matter when the vault root is / or similar)
  "proc", "sys", "dev", "run", "boot", "lost+found", "snap",
  // build/dependency noise
  "__pycache__", "venv", "target", "dist",
  // Windows-side junk (WSL /mnt/c walks)
  "System Volume Information", "$RECYCLE.BIN",
]);

// Kept for any external importers expecting the old name.
export const SKIP_DIRS = HARD_SKIP_DIRS;

function isDotName(name) {
  return name.startsWith(".");
}

// Per-directory cache of Windows hidden-attribute entry names. Only ever
// populated by the explicit "scan for hidden folders" pass (see
// scanHiddenCandidates below) — never on the default walk, which stays a
// cheap, shell-out-free filename check on every platform.
const winHiddenCache = new Map();

function winHiddenNames(dir) {
  if (process.platform !== "win32") return new Set();
  if (winHiddenCache.has(dir)) return winHiddenCache.get(dir);
  let names = new Set();
  try {
    const out = execFileSync("cmd.exe", ["/c", "dir", "/a:h", "/b", dir], {
      encoding: "utf-8",
      windowsHide: true,
    });
    names = new Set(out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  } catch {
    // No hidden entries, or the dir vanished/unreadable — treat as none.
  }
  winHiddenCache.set(dir, names);
  return names;
}

/**
 * A folder is "revealed" if it (or an ancestor) is in the revealed set —
 * hiding/revealing is recursive, so once a folder is revealed its whole
 * subtree is walked normally.
 */
function isRevealed(rel, revealed) {
  if (!revealed || !revealed.size) return false;
  let cur = rel;
  while (true) {
    if (revealed.has(cur)) return true;
    const i = cur.lastIndexOf("/");
    if (i < 0) return cur === "" ? false : revealed.has("");
    cur = cur.slice(0, i);
  }
}

function skippable(entry, childRel, revealed) {
  if (HARD_SKIP_DIRS.has(entry.name)) return true;
  if (isRevealed(childRel, revealed)) return false;
  return isDotName(entry.name);
}

/** readdir that treats unreadable/vanished directories as empty. */
export function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * The single recursive walker for the vault. It owns the recursion and the
 * skip/reveal rules so they live in exactly one place; every public listing
 * below is a thin collector over it.
 *
 * `filter(dir, childRel, entry)` decides what happens to each non-skipped
 * entry and must return one of:
 *   - "descend" : recurse into this directory (directories only)
 *   - "collect" : pass to `collect`, do not recurse
 *   - "both"    : collect AND recurse (used by the hidden-candidates scan)
 *   - falsy     : skip
 * When `filter` is omitted, directories are descended and files skipped.
 *
 * `collect(dir, childRel, entry)` is called for every entry `filter` returned
 * "collect"/"both" for.
 *
 * Options:
 *   - `revealed`  : Set of vault-relative folder paths ("" = root) that opt
 *     dot-folders back into the walk (settings.js `revealedFolders`).
 *   - `startRel`  : vault-relative folder to begin the walk in (default root).
 *   - `maxDepth`  : maximum entry depth to consider (default Infinity). A
 *     value of 1 lists only the direct children of `startRel`.
 *   - `skip`      : predicate `(entry, childRel) => boolean` for "do not
 *     consider this entry at all". Defaults to `skippable` (the vault's
 *     hard-skip + reveal/dot rules); the hidden-candidates scan overrides it
 *     to skip only `HARD_SKIP_DIRS`, so dot-folders stay discoverable.
 */
export function walk(vaultPath, { revealed, startRel = "", maxDepth = Infinity, filter, collect, skip } = {}) {
  const isSkipped = skip ?? ((entry, childRel) => skippable(entry, childRel, revealed));
  const startDir = startRel ? path.join(vaultPath, startRel) : vaultPath;
  const visit = (dir, rel, depth) => {
    for (const entry of safeReaddir(dir)) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (isSkipped(entry, childRel)) continue;
      const decision = filter
        ? filter(dir, childRel, entry)
        : entry.isDirectory()
          ? "descend"
          : false;
      if (decision === "collect" || decision === "both") {
        if (depth + 1 <= maxDepth) collect?.(dir, childRel, entry);
      }
      if ((decision === "descend" || decision === "both") && entry.isDirectory()) {
        if (maxDepth === Infinity || depth + 1 < maxDepth) {
          visit(path.join(dir, entry.name), childRel, depth + 1);
        }
      }
    }
  };
  visit(startDir, startRel, 0);
}

// File extensions the engine may pull into a note during ingestion. Shared
// here so the ingest walker and the ingest-extensions guard use one source.
export const INGESTIBLE_EXTS = new Set([".md", ".txt", ".pdf", ".docx"]);

/**
 * Recursively list all .md files under the vault, as vault-relative paths.
 * `revealed` (Set of vault-relative folder paths, "" = root) opts specific
 * dot-folders back into indexing — see settings.js `revealedFolders`.
 */
export function listMarkdownFiles(vaultPath, { revealed } = {}) {
  const out = [];
  walk(vaultPath, {
    revealed,
    filter: (_dir, _childRel, entry) =>
      entry.isDirectory() ? "descend" : entry.name.endsWith(".md") ? "collect" : false,
    collect: (dir, _childRel, entry) =>
      out.push(path.relative(vaultPath, path.join(dir, entry.name)).split(path.sep).join("/")),
  });
  return out.sort();
}

/** Top-level folders of the vault (candidate homes for new notes). */
export function listFolders(vaultPath, { revealed } = {}) {
  const out = [];
  walk(vaultPath, {
    revealed,
    maxDepth: 1,
    filter: (_dir, _childRel, entry) => (entry.isDirectory() ? "collect" : false),
    collect: (_dir, _childRel, entry) => out.push(entry.name),
  });
  return out;
}

/**
 * Every folder under the vault (vault-relative, "" = the root itself),
 * skip rules applied. Used by folder-index generation and the interface's
 * folder tree / hidden-folders picker.
 */
export function listAllFolders(vaultPath, { revealed } = {}) {
  const out = [""];
  walk(vaultPath, {
    revealed,
    filter: (_dir, _childRel, entry) => (entry.isDirectory() ? "both" : false),
    collect: (_dir, childRel) => out.push(childRel),
  });
  return out;
}

/**
 * Direct children of one vault folder, split by kind (skip rules applied).
 * rel "" means the vault root.
 */
export function listFolderEntries(vaultPath, rel, { revealed } = {}) {
  const dirs = [];
  const mdFiles = [];
  const otherFiles = [];
  walk(vaultPath, {
    revealed,
    startRel: rel ?? "",
    maxDepth: 1,
    filter: (_dir, _childRel, entry) => (entry.isDirectory() || entry.isFile() ? "collect" : false),
    collect: (_dir, _childRel, entry) => {
      (entry.isDirectory() ? dirs : entry.name.endsWith(".md") ? mdFiles : otherFiles).push(entry.name);
    },
  });
  dirs.sort();
  mdFiles.sort();
  otherFiles.sort();
  return { dirs, mdFiles, otherFiles };
}

/**
 * Explicit, opt-in scan for folders normally hidden from the vault walk —
 * dot-folders everywhere, plus (on Windows) folders carrying the real
 * hidden file attribute even without a dot prefix. Never called during
 * normal sync/indexing: only by the "reveal hidden folders" UI action,
 * since the Windows attribute check shells out per directory.
 */
export function scanHiddenCandidates(vaultPath) {
  const out = [];
  walk(vaultPath, {
    // Only the hard-noise dirs are skipped here — dot-folders must reach the
    // filter so they can be surfaced as hidden candidates.
    skip: (entry) => HARD_SKIP_DIRS.has(entry.name),
    filter: (dir, _childRel, entry) => {
      if (!entry.isDirectory()) return false;
      const winHidden = winHiddenNames(dir);
      return isDotName(entry.name) || winHidden.has(entry.name) ? "both" : "descend";
    },
    collect: (_dir, childRel) => out.push(childRel),
  });
  return out.sort();
}

/**
 * Recursively list every file under `startRel` whose extension is ingestible
 * (see INGESTIBLE_EXTS), as absolute paths. Shared by engine.ingestPath so the
 * skip rules are owned by `walk` and never re-expressed. Returns absolute paths
 * (matching the historical #walkIngestible contract the engine consumes).
 */
export function listIngestibleFiles(vaultPath, { startRel = "", revealed } = {}) {
  const out = [];
  walk(vaultPath, {
    revealed,
    startRel,
    filter: (_dir, _childRel, entry) =>
      entry.isDirectory() ? "descend" : INGESTIBLE_EXTS.has(path.extname(entry.name).toLowerCase()) ? "collect" : false,
    collect: (dir, _childRel, entry) => out.push(path.join(dir, entry.name)),
  });
  return out;
}
