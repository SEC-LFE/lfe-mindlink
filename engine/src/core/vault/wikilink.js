// Wikilink extraction / resolution / slug helpers. No filesystem access.
import path from "node:path";

/** Extract [[wikilink]] targets, ignoring heading (#...) and alias (|...) parts. */
export function extractWikilinks(markdown) {
  const targets = [];
  const re = /\[\[([^\]|#\\]+)\\?(?:#[^\]|\\]*)?(?:\\?\|[^\]]*)?\]\]/g;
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
