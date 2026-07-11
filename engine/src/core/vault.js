// Vault file helpers: the vault's .md files are always the source of truth
// (see schema.sql header and plan Section 7 "metadata drift").
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import matter from "gray-matter";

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
 * Recursively list all .md files under the vault, as vault-relative paths.
 * `revealed` (Set of vault-relative folder paths, "" = root) opts specific
 * dot-folders back into indexing — see settings.js `revealedFolders`.
 */
export function listMarkdownFiles(vaultPath, { revealed } = {}) {
  const out = [];
  const walk = (dir, rel) => {
    for (const entry of safeReaddir(dir)) {
      if (entry.isDirectory()) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (!skippable(entry, childRel, revealed)) walk(path.join(dir, entry.name), childRel);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        out.push(path.relative(vaultPath, path.join(dir, entry.name)).split(path.sep).join("/"));
      }
    }
  };
  walk(vaultPath, "");
  return out.sort();
}

/** Top-level folders of the vault (candidate homes for new notes). */
export function listFolders(vaultPath, { revealed } = {}) {
  return safeReaddir(vaultPath)
    .filter((e) => e.isDirectory() && !skippable(e, e.name, revealed))
    .map((e) => e.name)
    .sort();
}

/**
 * Every folder under the vault (vault-relative, "" = the root itself),
 * skip rules applied. Used by folder-index generation and the interface's
 * folder tree / hidden-folders picker.
 */
export function listAllFolders(vaultPath, { revealed } = {}) {
  const out = [""];
  const walk = (dir, rel) => {
    for (const entry of safeReaddir(dir)) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !skippable(entry, childRel, revealed)) {
        out.push(childRel);
        walk(path.join(dir, entry.name), childRel);
      }
    }
  };
  walk(vaultPath, "");
  return out;
}

/**
 * Direct children of one vault folder, split by kind (skip rules applied).
 * rel "" means the vault root.
 */
export function listFolderEntries(vaultPath, rel, { revealed } = {}) {
  const abs = rel ? path.join(vaultPath, rel) : vaultPath;
  const dirs = [];
  const mdFiles = [];
  const otherFiles = [];
  const hereRevealed = isRevealed(rel ?? "", revealed);
  for (const entry of safeReaddir(abs)) {
    if (entry.isDirectory()) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (!skippable(entry, childRel, revealed)) dirs.push(entry.name);
    } else if (entry.isFile() && (hereRevealed || !entry.name.startsWith("."))) {
      (entry.name.endsWith(".md") ? mdFiles : otherFiles).push(entry.name);
    }
  }
  dirs.sort(); mdFiles.sort(); otherFiles.sort();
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
  const walk = (dir, rel) => {
    const winHidden = winHiddenNames(dir);
    for (const entry of safeReaddir(dir)) {
      if (!entry.isDirectory() || HARD_SKIP_DIRS.has(entry.name)) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (isDotName(entry.name) || winHidden.has(entry.name)) {
        out.push(childRel);
        // Hidden folders can contain their own subfolders; surface the
        // whole subtree as candidates too (revealing one need not reveal
        // nested siblings the user didn't ask for).
        walk(path.join(dir, entry.name), childRel);
      } else {
        walk(path.join(dir, entry.name), childRel);
      }
    }
  };
  walk(vaultPath, "");
  return out.sort();
}

/**
 * Parse one note file into { path, title, tags, created, content, body }.
 * `content` is the full raw file; `body` is content minus frontmatter.
 */
export function parseNote(vaultPath, relPath) {
  const abs = path.join(vaultPath, relPath);
  const raw = fs.readFileSync(abs, "utf-8");
  const { data, content: body } = matter(raw);
  const stat = fs.statSync(abs);
  return {
    path: relPath,
    title: typeof data.title === "string" && data.title.trim() ? data.title.trim() : path.basename(relPath, ".md"),
    // Raw frontmatter group (or null); resolution against groups.md folder
    // defaults happens in the engine (core/groups.js resolveGroup).
    fmGroup: typeof data.group === "string" && data.group.trim() ? data.group.trim().toLowerCase() : null,
    tags: normalizeTags(data.tags),
    created: typeof data.created === "string" ? data.created : stat.birthtime.toISOString(),
    updated: stat.mtime.toISOString(),
    content: raw,
    body,
  };
}

/** Tags may arrive as a YAML list, a comma string, or "#tag" strings. */
export function normalizeTags(tags) {
  let list = [];
  if (Array.isArray(tags)) list = tags;
  else if (typeof tags === "string") list = tags.split(/[,\s]+/);
  return [...new Set(
    list
      .map((t) => String(t).trim().replace(/^#/, "").toLowerCase())
      .filter(Boolean)
  )];
}

/** Extract [[wikilink]] targets, ignoring heading (#...) and alias (|...) parts. */
export function extractWikilinks(markdown) {
  const targets = [];
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(markdown)) !== null) {
    const t = m[1].trim();
    if (t) targets.push(t);
  }
  return targets;
}

/**
 * Resolve a wikilink target to a vault-relative path, Obsidian-style:
 * exact relative path first, then unique basename match.
 */
export function resolveWikilink(target, allPaths) {
  const want = target.endsWith(".md") ? target : `${target}.md`;
  const exact = allPaths.find((p) => p === want || p.toLowerCase() === want.toLowerCase());
  if (exact) return exact;
  const base = path.basename(want).toLowerCase();
  const byName = allPaths.filter((p) => path.basename(p).toLowerCase() === base);
  return byName.length >= 1 ? byName[0] : null;
}

export function slugify(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "note";
}

/** Serialize a note back to Obsidian-compatible markdown with YAML frontmatter. */
export function buildNoteMarkdown({ title, tags, created, body }) {
  return matter.stringify(body.replace(/^\n+/, ""), {
    title,
    tags,
    created,
  });
}

export function readFileRaw(vaultPath, relPath) {
  return fs.readFileSync(path.join(vaultPath, relPath), "utf-8");
}

export function writeNoteFile(vaultPath, relPath, content) {
  const abs = path.join(vaultPath, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content.endsWith("\n") ? content : content + "\n", "utf-8");
  return abs;
}

/** "AI/rag-pipelines.md" -> "AI/rag-pipelines" (wikilink form used in the seed vault). */
export function pathToWikilink(relPath) {
  return relPath.replace(/\.md$/, "");
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Split a note's raw text into its YAML frontmatter block (including the
 * `---` delimiters, or "" when absent) and the body that follows. The two
 * pieces rejoin byte-for-byte to the original, so callers can rewrite the
 * body and preserve the frontmatter verbatim. This is the single place the
 * frontmatter-block boundary is detected.
 *
 * @param {string} raw
 * @returns {{frontmatter: string, body: string}}
 */
export function splitFrontmatter(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { frontmatter: "", body: raw };
  return { frontmatter: m[0], body: raw.slice(m[0].length) };
}

/**
 * Read/modify/write one YAML frontmatter field, preserving the rest of the
 * block and all body content verbatim. The single seam for frontmatter
 * editing — callers must not re-implement the frontmatter-block split or the
 * tag/group regex.
 *
 * @param {string} vaultPath
 * @param {string} relPath
 * @param {string} key - frontmatter key, e.g. "tags" or "group"
 * @param {string} value - the text written after `${key}: `; pass "" / null /
 *   undefined to remove the field. For a YAML list, the caller pre-serializes
 *   it (e.g. `["a", "b"]`).
 * @returns {{changed: boolean}}
 */
export function setFrontmatterField(vaultPath, relPath, key, value) {
  const abs = path.join(vaultPath, relPath);
  if (!abs.startsWith(vaultPath)) throw new Error(`Path escapes the vault: ${relPath}`);
  if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath}`);

  const raw = readFileRaw(vaultPath, relPath);
  const empty = value === null || value === undefined || value === "";
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n?/);

  // Nothing to remove and no frontmatter to remove it from.
  if (empty && !fmMatch) return { changed: false };

  const entry = new RegExp(`^${escapeRegex(key)}:[^\\n]*(?:\\n[ \\t]+-[^\\n]*)*`, "m");
  let next;
  if (fmMatch) {
    const fm = fmMatch[1];
    if (!empty) {
      const line = `${key}: ${value}`;
      const updated = entry.test(fm) ? fm.replace(entry, line) : `${fm}\n${line}`;
      next = `---\n${updated}\n---\n${raw.slice(fmMatch[0].length)}`;
    } else {
      // Remove the key (and any following block-list `- item` lines).
      const stripped = fm.split("\n").filter((l) => !entry.test(l)).join("\n");
      next = stripped.trim()
        ? `---\n${stripped}\n---\n${raw.slice(fmMatch[0].length)}`
        : raw.slice(fmMatch[0].length).replace(/^\n+/, "");
    }
  } else if (!empty) {
    next = `---\n${key}: ${value}\n---\n\n${raw.replace(/^\n+/, "")}`;
  } else {
    return { changed: false };
  }

  if (next === raw) return { changed: false };
  writeNoteFile(vaultPath, relPath, next);
  return { changed: true };
}

/**
 * Idempotently append a backlink to `targetRel`'s `Related:` section, pointing
 * at `newNoteRelPath`. The single seam for `Related:` line editing.
 *
 * @param {string} vaultPath
 * @param {string} targetRel - note that receives the backlink
 * @param {string} newNoteRelPath - note the backlink should point to
 * @returns {{changed: boolean}}
 */
export function appendBacklink(vaultPath, targetRel, newNoteRelPath) {
  const link = `[[${pathToWikilink(newNoteRelPath)}]]`;
  const raw = readFileRaw(vaultPath, targetRel);
  if (raw.includes(link)) return { changed: false };
  const lines = raw.trimEnd().split("\n");
  const relatedIdx = lines.findLastIndex((l) => l.startsWith("Related:"));
  if (relatedIdx >= 0) lines[relatedIdx] += `, ${link}`;
  else lines.push("", `Related: ${link}`);
  writeNoteFile(vaultPath, targetRel, lines.join("\n"));
  return { changed: true };
}


/**
 * Wikilink syntax cannot express paths containing [ ] # | ^ — e.g. Next.js
 * route folders like "app/api/loans/[id]/". Obsidian has the same limit.
 * Anything emitting [[links]] must check this first; unlinkable paths get
 * listed as plain text instead.
 */
export function isWikilinkable(relPath) {
  return !/[[\]#|^]/.test(relPath);
}
