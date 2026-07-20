// Note parse / serialize / read / write. The vault's .md files are always the
// source of truth (see schema.sql header and plan Section 7 "metadata drift").
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { pathToWikilink, isWikilinkable } from "./wikilink.js";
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

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
}

/**
 * Render one index-entry bullet for a note/file path. Shared by the master
 * index (#addToMasterIndex) and the folder-index Notes/Files sections
 * (#folderIndexMarkdown) so the wikilinkability rule, the [[wikilink]] form,
 * and the plain-text fallback stay expressed in exactly one place.
 *
 * Paths that can't be wikilinked (those containing [ ] # | ^ — see
 * isWikilinkable, e.g. a Next.js `app/api/[id]/` route folder) are listed as
 * plain text instead of a broken [[link]].
 *
 * The folder-index "## Folders" section's subfolder links (which point at a
 * subfolder's own `index.md` or fall back to plain `name/`) are NOT shared —
 * that formatting is folder-index-specific and stays in #folderIndexMarkdown.
 *
 * @param {string} relPath - vault-relative path, e.g. "AI/Security/zero-trust".
 * @param {object} [opts]
 * @param {string} [opts.name] - display text; defaults to the path's basename.
 * @param {string} [opts.indent] - leading spaces prepended to the bullet.
 * @returns {string} a single "- ..." bullet line (no trailing newline).
 */
export function renderIndexLink(relPath, { name, indent = "" } = {}) {
  const label = name ?? relPath.split("/").pop();
  return isWikilinkable(relPath)
    ? `${indent}- [[${pathToWikilink(relPath)}]]`
    : `${indent}- \`${label}\``;
}

