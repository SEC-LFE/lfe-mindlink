// Frontmatter read / modify. The single seam for editing the YAML block.
import fs from "node:fs";
import path from "node:path";
import { readFileRaw, writeNoteFile } from "./noteIO.js";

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
