// Vault file helpers: the vault's .md files are always the source of truth
// (see schema.sql header and plan Section 7 "metadata drift").
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";

// The vault root may be as small as one folder or as large as the whole
// filesystem, so walks must survive anything: system/noise dirs are skipped
// by name, and unreadable dirs (permissions, vanished mid-walk) are skipped
// silently instead of aborting the walk.
export const SKIP_DIRS = new Set([
  ".mindlink", ".vaultmind", ".obsidian", ".git", "node_modules",
  // Linux system dirs (matter when the vault root is / or similar)
  "proc", "sys", "dev", "run", "boot", "lost+found", "snap",
  // build/dependency noise
  "__pycache__", "venv", "target", "dist",
  // Windows-side junk (WSL /mnt/c walks)
  "System Volume Information", "$RECYCLE.BIN",
]);

function skippable(entry) {
  return SKIP_DIRS.has(entry.name) || entry.name.startsWith(".");
}

/** readdir that treats unreadable/vanished directories as empty. */
export function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** Recursively list all .md files under the vault, as vault-relative paths. */
export function listMarkdownFiles(vaultPath) {
  const out = [];
  const walk = (dir) => {
    for (const entry of safeReaddir(dir)) {
      if (entry.isDirectory()) {
        if (!skippable(entry)) walk(path.join(dir, entry.name));
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        out.push(path.relative(vaultPath, path.join(dir, entry.name)).split(path.sep).join("/"));
      }
    }
  };
  walk(vaultPath);
  return out.sort();
}

/** Top-level folders of the vault (candidate homes for new notes). */
export function listFolders(vaultPath) {
  return safeReaddir(vaultPath)
    .filter((e) => e.isDirectory() && !skippable(e))
    .map((e) => e.name)
    .sort();
}

/**
 * Every folder under the vault (vault-relative, "" = the root itself),
 * skip rules applied. Used by folder-index generation.
 */
export function listAllFolders(vaultPath) {
  const out = [""];
  const walk = (dir, rel) => {
    for (const entry of safeReaddir(dir)) {
      if (entry.isDirectory() && !skippable(entry)) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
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
export function listFolderEntries(vaultPath, rel) {
  const abs = rel ? path.join(vaultPath, rel) : vaultPath;
  const dirs = [];
  const mdFiles = [];
  const otherFiles = [];
  for (const entry of safeReaddir(abs)) {
    if (entry.isDirectory()) {
      if (!skippable(entry)) dirs.push(entry.name);
    } else if (entry.isFile() && !entry.name.startsWith(".")) {
      (entry.name.endsWith(".md") ? mdFiles : otherFiles).push(entry.name);
    }
  }
  dirs.sort(); mdFiles.sort(); otherFiles.sort();
  return { dirs, mdFiles, otherFiles };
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

/**
 * Wikilink syntax cannot express paths containing [ ] # | ^ — e.g. Next.js
 * route folders like "app/api/loans/[id]/". Obsidian has the same limit.
 * Anything emitting [[links]] must check this first; unlinkable paths get
 * listed as plain text instead.
 */
export function isWikilinkable(relPath) {
  return !/[[\]#|^]/.test(relPath);
}
