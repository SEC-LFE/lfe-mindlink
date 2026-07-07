// Link groups: notes belong to a group (public/private/hidden or custom), and
// groups.md at the vault root decides which groups may LINK to which. Same
// philosophy as linkmap.md — a deterministic, self-documenting vault file that
// travels with the notes, applied with no AI involved.
//
// Semantics:
//   - a note's group = frontmatter `group:` field, else the deepest matching
//     folder default from groups.md, else "public"
//   - a group can always link within itself
//   - an explicit rule line (`- private -> private, public`) fully defines a
//     group's other allowed targets; `*` means everything
//   - a group with NO rule line may link only to itself and public
//   - traits: `private` (never enters AI prompts without explicit consent),
//     `hidden` (invisible in the interface behind a session-only reveal
//     toggle; implies private). Built-ins public/private/hidden carry their
//     traits implicitly; custom groups opt in: `- work (private)`.

export const GROUPS_FILE = "groups.md";
export const DEFAULT_GROUP = "public";

export const TRAIT_AI = "ai-restricted";
export const TRAIT_HIDDEN = "hidden";

const BUILTIN_TRAITS = {
  public: [],
  private: [TRAIT_AI],
  hidden: [TRAIT_AI, TRAIT_HIDDEN],
};

/**
 * Parse groups.md. Prose, headings and fenced code are ignored, so the file
 * documents itself (fenced examples are never parsed — same as linkmap.md).
 * Sections are found by heading text: "folder" -> folder defaults,
 * "rule" -> link rules, otherwise "group" -> group definitions.
 *
 * @param {string} raw - groups.md content ("" gives the built-in defaults)
 * @returns {{
 *   groups: Map<string, Set<string>>,        // name -> traits
 *   folderDefaults: {folder: string, group: string}[],
 *   rules: Map<string, Set<string>>          // src group -> allowed targets
 * }}
 */
export function parseGroups(raw) {
  const groups = new Map();
  for (const [name, traits] of Object.entries(BUILTIN_TRAITS)) groups.set(name, new Set(traits));
  const folderDefaults = [];
  const rules = new Map();

  let section = null;
  let inCode = false;
  for (const line of String(raw ?? "").split("\n")) {
    if (line.trimStart().startsWith("```")) { inCode = !inCode; continue; }
    if (inCode) continue;

    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      const h = heading[1].toLowerCase();
      section = h.includes("folder") ? "folders" : h.includes("rule") ? "rules" : h.includes("group") ? "groups" : null;
      continue;
    }
    const item = line.match(/^\s*[-*]\s+(.+)$/);
    if (!item || !section) continue;
    const text = item[1].trim();

    if (section === "groups") {
      // "- work" or "- work (private)" or "- secrets (hidden)"
      const m = text.match(/^([a-z0-9][\w-]*)\s*(?:\(([^)]*)\))?\s*$/i);
      if (!m) continue;
      const name = m[1].toLowerCase();
      const traits = new Set(groups.get(name) ?? []);
      for (const t of (m[2] ?? "").split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        if (t === "private" || t === TRAIT_AI) traits.add(TRAIT_AI);
        if (t === TRAIT_HIDDEN) { traits.add(TRAIT_HIDDEN); traits.add(TRAIT_AI); }
      }
      groups.set(name, traits);
    } else if (section === "folders") {
      // "- Cybersecurity -> private" (also => and :), folder may contain /
      const m = text.match(/^(.+?)\s*(?:->|=>|:)\s*([\w-]+)\s*$/);
      if (!m) continue;
      const folder = m[1].trim().replace(/^\/+|\/+$/g, "");
      if (folder) folderDefaults.push({ folder, group: m[2].toLowerCase() });
    } else if (section === "rules") {
      // "- private -> private, public"   "- vip -> *"   "- sealed -> none"
      const m = text.match(/^([\w-]+)\s*(?:->|=>|:)\s*(.*)$/);
      if (!m) continue;
      const targets = new Set(
        m[2].split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter((s) => s && s !== "none")
      );
      rules.set(m[1].toLowerCase(), targets);
    }
  }

  // Groups referenced only via folder defaults or rules exist too (traitless).
  for (const { group } of folderDefaults) if (!groups.has(group)) groups.set(group, new Set());
  for (const [src, targets] of rules) {
    if (!groups.has(src)) groups.set(src, new Set());
    for (const t of targets) if (t !== "*" && !groups.has(t)) groups.set(t, new Set());
  }
  return { groups, folderDefaults, rules };
}

/**
 * Resolve a note's group: frontmatter `group:` wins, else the deepest
 * matching folder default, else public. Unknown group names are accepted
 * as-is (a group doesn't need declaring unless it wants traits).
 */
export function resolveGroup(config, relPath, fmGroup) {
  if (typeof fmGroup === "string" && fmGroup.trim()) return fmGroup.trim().toLowerCase();
  let best = null;
  for (const d of config.folderDefaults) {
    if (relPath.startsWith(d.folder + "/") && (!best || d.folder.length > best.folder.length)) best = d;
  }
  return best?.group ?? DEFAULT_GROUP;
}

/** May a note in `src` contain a link to a note in `dst`? */
export function canLink(config, src, dst) {
  if (src === dst) return true; // within a group, always
  const rule = config.rules.get(src);
  if (rule) return rule.has("*") || rule.has(dst);
  return dst === DEFAULT_GROUP; // no rule: own group + public only
}

export function groupTraits(config, name) {
  return config.groups.get(name) ?? new Set();
}

export function isHiddenGroup(config, name) {
  return groupTraits(config, name).has(TRAIT_HIDDEN);
}

export function isAiRestricted(config, name) {
  return groupTraits(config, name).has(TRAIT_AI);
}

/** Plain-JSON view of a parsed config, for the HTTP API / interface. */
export function serializeGroups(config) {
  return {
    groups: Object.fromEntries([...config.groups].map(([n, t]) => [n, [...t]])),
    folderDefaults: config.folderDefaults,
    rules: Object.fromEntries([...config.rules].map(([s, t]) => [s, [...t]])),
  };
}

/**
 * Serialize a structured config (the same plain-JSON shape serializeGroups
 * emits and the interface's form edits) back into a self-documenting
 * groups.md. Round-trips through parseGroups: prose is regenerated from the
 * template, only the list items carry data.
 *
 * @param {{
 *   groups?: Record<string, string[]>,
 *   folderDefaults?: {folder: string, group: string}[],
 *   rules?: Record<string, string[]>
 * }} structured
 */
export function buildGroupsMarkdown(structured = {}) {
  const groups = structured.groups ?? {};
  const folderDefaults = structured.folderDefaults ?? [];
  const rules = structured.rules ?? {};

  const nameOk = (n) => /^[a-z0-9][\w-]*$/i.test(n);
  const groupLines = [];
  for (const name of ["public", "private", "hidden"]) groupLines.push(`- ${name}`);
  for (const [name, traits] of Object.entries(groups)) {
    const n = String(name).toLowerCase();
    if (n === "public" || n === "private" || n === "hidden") continue; // built-ins carry traits implicitly
    if (!nameOk(n)) throw new Error(`Invalid group name: ${name}`);
    const t = new Set(traits ?? []);
    const suffix = t.has(TRAIT_HIDDEN) ? " (hidden)" : t.has(TRAIT_AI) ? " (private)" : "";
    groupLines.push(`- ${n}${suffix}`);
  }

  const folderLines = [];
  for (const d of folderDefaults) {
    const folder = String(d.folder ?? "").trim().replace(/^\/+|\/+$/g, "");
    const group = String(d.group ?? "").trim().toLowerCase();
    if (!folder || !group) continue;
    if (!nameOk(group)) throw new Error(`Invalid group name: ${d.group}`);
    folderLines.push(`- ${folder} -> ${group}`);
  }

  const ruleLines = [];
  for (const [src, targets] of Object.entries(rules)) {
    const s = String(src).toLowerCase();
    if (!nameOk(s)) throw new Error(`Invalid group name: ${src}`);
    const t = [...new Set((targets ?? []).map((x) => String(x).trim().toLowerCase()).filter(Boolean))];
    ruleLines.push(`- ${s} -> ${t.includes("*") ? "*" : t.length ? t.join(", ") : "none"}`);
  }

  return [
    "---", "title: Link Groups", "tags: [groups]", "---", "",
    "# Link Groups", "",
    "Notes belong to a group; the rules below decide which groups may link to",
    "which. A group can always link within itself; a group with no rule line",
    "may link only to itself and public. Notes with no group are public.",
    "A note picks its group from its `group:` frontmatter field, else from the",
    "deepest folder default below.", "",
    "Traits (in parentheses): `private` = never sent to the AI without your",
    "approval; `hidden` = invisible in the app behind the reveal toggle (also",
    "implies private).", "",
    "## Groups", "",
    ...groupLines, "",
    "## Folder groups", "",
    ...(folderLines.length ? folderLines : ["No folder defaults yet — add one like `- Journal -> private`."]), "",
    "## Link rules", "",
    ...ruleLines, "",
  ].join("\n");
}

/** Self-documenting starter groups.md (mirrors the linkmap.md template). */
export function groupsTemplate() {
  return [
    "---", "title: Link Groups", "tags: [groups]", "---", "",
    "# Link Groups", "",
    "Notes belong to a group; the rules below decide which groups may link to",
    "which. A group can always link within itself; a group with no rule line",
    "may link only to itself and public. Notes with no group are public.",
    "A note picks its group from its `group:` frontmatter field, else from the",
    "deepest folder default below.", "",
    "Traits (in parentheses): `private` = never sent to the AI without your",
    "approval; `hidden` = invisible in the app behind the reveal toggle (also",
    "implies private). The built-ins public/private/hidden already have their",
    "traits — list a custom group here only to give it traits, e.g.:", "",
    "```", "- work (private)", "- secrets (hidden)", "```", "",
    "## Groups", "",
    "- public", "- private", "- hidden", "",
    "## Folder groups", "",
    "Map folders to a default group, like:", "",
    "```", "- Journal -> private", "```", "",
    "## Link rules", "",
    "- public -> public",
    "- private -> private, public",
    "- hidden -> hidden, private, public", "",
  ].join("\n");
}
