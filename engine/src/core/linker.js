// Linker. Phase 1 (plan Section 5) shipped tag/keyword overlap only. Phase 2
// calls for refining this with embeddings/semantic similarity "for better
// link suggestions as the vault grows" — that's blended in below alongside
// the original signals, rather than replacing them: shared tags and verbatim
// title mentions are still strong, cheap, exact signals worth keeping.
import { cosineSimilarity, unpackVector } from "./embeddings.js";
import { isWikilinkable } from "./vault.js";
import { canLink, DEFAULT_GROUP } from "./groups.js";

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have how in is it its of on or that the this to was what when where which who will with your you not new note notes".split(" ")
);

function tokenize(text) {
  return new Set(
    String(text)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w))
  );
}

const MIN_SIMILARITY = 0.35; // below this, semantic scores contribute nothing

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Wikipedia-style inline linking: turn the first mention of each known
 * term into an inline [[path|matched text]] wikilink, in place.
 *
 * Rules (deliberately conservative — a bad inline link is worse than none):
 *   - one link per target note, first mention wins
 *   - matching is case-insensitive on word boundaries; the note's own
 *     display text is preserved via the |alias form
 *   - never touches: fenced code blocks, inline code, headings, existing
 *     wikilinks, "Related:" lines, or pure link-list items (## Related)
 *   - never links a note to itself
 *
 * @param {string} body - markdown body (frontmatter already stripped)
 * @param {{term: string, path: string}[]} terms - sorted longest-term-first
 * @param {{selfPath?: string, skipTargets?: Set<string>}} [opts] - skipTargets:
 *   notes the body already links to (don't link the same target twice)
 * @returns {{body: string, linked: {term: string, path: string}[]}}
 */
export function inlineLinkBody(body, terms, { selfPath, skipTargets } = {}) {
  const lines = body.split("\n");
  const usedTargets = new Set(skipTargets ?? []);
  const linked = [];
  let inCode = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (line.trimStart().startsWith("```")) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (/^\s*#/.test(line)) continue;         // headings
    if (/^Related:/.test(line)) continue;      // backlink line
    if (/^\s*-\s*\[\[/.test(line)) continue;   // link-list items (## Related etc.)

    for (const { term, path: target } of terms) {
      if (usedTargets.has(target) || target === selfPath) continue;
      // Re-split each time so freshly inserted [[links]] are protected from
      // later (shorter) terms matching inside them.
      const parts = line.split(/(\[\[[^\]]*\]\]|`[^`]*`)/);
      const re = new RegExp(`(?<![\\w-])(${escapeRegex(term)})(?![\\w-])`, "i");
      let replaced = false;
      for (let p = 0; p < parts.length && !replaced; p += 2) { // even = plain text
        const m = parts[p].match(re);
        if (!m) continue;
        parts[p] =
          parts[p].slice(0, m.index) +
          `[[${target.replace(/\.md$/, "")}|${m[1]}]]` +
          parts[p].slice(m.index + m[1].length);
        replaced = true;
      }
      if (replaced) {
        line = parts.join("");
        usedTargets.add(target);
        linked.push({ term, path: target });
      }
    }
    lines[i] = line;
  }
  return { body: lines.join("\n"), linked };
}

/**
 * Parse the user's linkmap file (linkmap.md at the vault root): a plain
 * markdown list of deterministic word -> note rules, applied on every sync
 * with no AI involved. Accepted line forms:
 *   - term -> [[Target]]
 *   - term => [[Target]]
 *   - term: [[Target]]
 * Anything else (prose, headings, code fences) is ignored, so the file can
 * document itself.
 * @returns {{term: string, target: string}[]} target is the raw wikilink text
 */
export function parseLinkmap(raw) {
  const entries = [];
  let inCode = false;
  for (const line of String(raw).split("\n")) {
    if (line.trimStart().startsWith("```")) { inCode = !inCode; continue; }
    if (inCode) continue;
    const m = line.match(/^\s*[-*]\s*(.+?)\s*(?:->|=>|:)\s*\[\[([^\]|#]+)/);
    if (!m) continue;
    const term = m[1].replace(/^["'`]|["'`]$/g, "").trim();
    const target = m[2].trim();
    if (term && target) entries.push({ term, target });
  }
  return entries;
}

/**
 * Build the term dictionary for inline linking from the active notes:
 * each note's title plus its de-hyphenated basename ("home-lab" -> "home
 * lab"), longest first so "home lab security" wins over "home lab".
 */
export function buildLinkTerms(notes, { excludePaths = [] } = {}) {
  const excluded = new Set(excludePaths);
  const seen = new Set();
  const terms = [];
  for (const note of notes) {
    if (excluded.has(note.path)) continue;
    if (!isWikilinkable(note.path)) continue; // can't be a [[target]]
    const basename = note.path.split("/").pop().replace(/\.md$/, "").replace(/-/g, " ");
    for (const candidate of [note.title, basename]) {
      const term = candidate.trim();
      const key = term.toLowerCase();
      // "index"/"readme" are filenames, not concepts — linking every mention
      // of the word "index" to some folder's index.md would be noise.
      if (term.length < 2 || seen.has(key) || key === "index" || key === "readme") continue;
      seen.add(key);
      terms.push({ term, path: note.path });
    }
  }
  return terms.sort((a, b) => b.term.length - a.term.length);
}

/**
 * Propose links from a draft note to existing notes in the index.
 *
 * Scoring (tuned iteratively per plan Section 7 "link quality"):
 *   +3  per shared tag
 *   +3  if the existing note's title appears verbatim in the draft text
 *   +1  per overlapping keyword between the draft and the note's title/tags
 *   +up to 10, scaled by cosine similarity of the drafts' embeddings, once
 *       similarity clears MIN_SIMILARITY (Phase 2 upgrade)
 *
 * @param {import("better-sqlite3").Database} db
 * @param {{title: string, tags: string[], content: string, embedding?: Float32Array}} draft
 * @param {{excludePath?: string, max?: number, minScore?: number,
 *   sourceGroup?: string, config?: import("./groups.js").GroupsConfig}} [opts] -
 *   sourceGroup + config: link-group rules (groups.md) supplied by the engine;
 *   when both are present, proposed targets are filtered to those the source
 *   group may link to
 * @returns {{path: string, title: string, score: number, reasons: string[]}[]}
 */
export function proposeLinks(db, draft, { excludePath, max = 5, minScore = 2, config, sourceGroup } = {}) {
  const notes = db
    .prepare(
      `SELECT n.id, n.path, n.title, n.embedding, COALESCE(n.grp, 'public') AS grp,
              COALESCE(GROUP_CONCAT(t.name, ','), '') AS tags
         FROM notes n
         LEFT JOIN note_tags nt ON nt.note_id = n.id
         LEFT JOIN tags t ON t.id = nt.tag_id
        WHERE n.status = 'active'
        GROUP BY n.id`
    )
    .all();
  // Note: DB rows expose the group as `grp` (COALESCE(n.grp,'public') AS grp);
  // buildPathGroupMap expects `group`, so normalize here once.
  const normNotes = notes.map((n) => ({ ...n, group: n.grp ?? DEFAULT_GROUP }));

  const draftTags = new Set((draft.tags ?? []).map((t) => t.toLowerCase()));
  const draftText = `${draft.title}\n${draft.content}`.toLowerCase();
  const draftWords = tokenize(draftText);
  const pathGroups = config && sourceGroup ? buildPathGroupMap(normNotes) : null;

  const scored = [];
  for (const note of notes) {
    if (excludePath && note.path === excludePath) continue;
    if (!isWikilinkable(note.path)) continue; // a proposed link we can't express is useless
    if (pathGroups && !linkGroupAllows(config, sourceGroup, note.path, pathGroups)) continue; // link-group rules forbid this target

    let score = 0;
    const reasons = [];
    const noteTags = note.tags ? note.tags.split(",") : [];

    const sharedTags = noteTags.filter((t) => draftTags.has(t));
    if (sharedTags.length) {
      score += 3 * sharedTags.length;
      reasons.push(`shared tags: ${sharedTags.join(", ")}`);
    }

    if (note.title.length > 3 && draftText.includes(note.title.toLowerCase())) {
      score += 3;
      reasons.push(`title "${note.title}" mentioned in draft`);
    }

    const noteWords = tokenize(`${note.title} ${noteTags.join(" ")}`);
    const overlap = [...noteWords].filter((w) => draftWords.has(w));
    if (overlap.length) {
      score += overlap.length;
      reasons.push(`keyword overlap: ${overlap.join(", ")}`);
    }

    if (draft.embedding && note.embedding) {
      const similarity = cosineSimilarity(draft.embedding, unpackVector(note.embedding));
      if (similarity >= MIN_SIMILARITY) {
        score += Math.round(similarity * 10);
        reasons.push(`semantic similarity: ${(similarity * 100).toFixed(0)}%`);
      }
    }

    if (score >= minScore) scored.push({ path: note.path, title: note.title, score, reasons });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, max);
}
/**
 * Link-group rules are the same policy everywhere a note picks link targets:
 * a source note in group G may target a note in group T only if canLink(G, T)
 * holds. These helpers (filterLinkableTerms / linkGroupAllows / buildPathGroupMap)
 * are the one place that policy lives; callers build a path→group map once and
 * ask. Historically Engine.search and Indexer.#applyLinkmap re-implemented the
 * rule inline (Engine.search read the raw traits Set; #applyLinkmap referenced
 * an undefined `allowedTerms`) — both now route through these helpers (issue #14).
 * approve(), autolinkNote(), and proposeLinks() already use this seam.
 */

/**
 * Map each note path to its group, so the link-group rule can be evaluated
 * against a target path without re-reading every note's frontmatter.
 * @param {{path: string, group?: string}[]} notes
 * @returns {Map<string, string>}
 */
export function buildPathGroupMap(notes) {
  return new Map(notes.map((n) => [n.path, n.group ?? DEFAULT_GROUP]));
}

/**
 * Predicate form of the link-group rule: may a note in `sourceGroup` carry a
 * link to the note at `targetPath`? A target with no known group defaults to
 * public (the same default the rest of the engine uses).
 *
 * @param {import("./groups.js").GroupsConfig} config
 * @param {string} sourceGroup
 * @param {string} targetPath
 * @param {Map<string, string>} pathGroups - from buildPathGroupMap
 */
export function linkGroupAllows(config, sourceGroup, targetPath, pathGroups) {
  return canLink(config, sourceGroup, pathGroups.get(targetPath) ?? DEFAULT_GROUP);
}

/**
 * Keep only the link terms whose target the source note's group is allowed to
 * link to. The single seam for "which targets may this note link to".
 *
 * @param {{term: string, path: string}[]} terms - sorted longest-term-first
 * @param {string} sourceGroup
 * @param {Map<string, string>} pathGroups - from buildPathGroupMap
 * @param {import("./groups.js").GroupsConfig} config
 * @returns {{term: string, path: string}[]}
 */
export function filterLinkableTerms(terms, sourceGroup, pathGroups, config) {
  return terms.filter((t) => linkGroupAllows(config, sourceGroup, t.path, pathGroups));
}

