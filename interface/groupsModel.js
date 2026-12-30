// groupsModel.js — the rules of the link-groups editor, with no DOM.
//
// The Settings > "link groups" form edits a working copy of groups.md:
//   { groups:        { name: [trait, ...] },        traits: "ai-restricted" (private), "hidden"
//     folderDefaults:[ { folder, group } ],
//     rules:         { sourceGroup: [targetGroup | "*", ...] } }
// (the same plain-JSON shape the engine's serializeGroups produces and
// POST /api/groups/config accepts).
//
// Every function here takes a config and returns a NEW config (or a plain
// answer); nothing is mutated, so the view can keep one `cfg` variable and the
// rules are testable in Node (groupsModel.test.js).

export const BUILTIN = ["public", "private", "hidden"];
export const BUILTIN_NOTE = {
  public: "built-in — the default; visible everywhere",
  private: "built-in — kept from the AI",
  hidden: "built-in — reveal toggle · kept from the AI",
};
export const PRIVATE = "ai-restricted";
export const HIDDEN = "hidden";
const NAME_RE = /^[a-z0-9][\w-]*$/;

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** Deep working copy of the shape GET /api/groups returns. */
export function cloneConfig(src) {
  return {
    groups: Object.fromEntries(Object.entries(src.groups ?? {}).map(([n, t]) => [n, [...t]])),
    folderDefaults: (src.folderDefaults ?? []).map((d) => ({ ...d })),
    rules: Object.fromEntries(Object.entries(src.rules ?? {}).map(([s, t]) => [s, [...t]])),
  };
}

export const groupNames = (cfg) => Object.keys(cfg.groups);

/** CSS class for a group's name chip: hidden wins over private. */
export function groupClass(traits) {
  const t = new Set(traits);
  return t.has(HIDDEN) ? "gp-hidden" : t.has(PRIVATE) ? "gp-private" : "";
}

/** Toggle the "private" trait. */
export function setPrivate(cfg, name, on) {
  const t = new Set(cfg.groups[name]);
  on ? t.add(PRIVATE) : t.delete(PRIVATE);
  return { ...cfg, groups: { ...cfg.groups, [name]: [...t] } };
}

/**
 * Toggle the "hidden" trait. Hidden implies private, so turning it on also
 * adds private; turning it off leaves private as it was.
 */
export function setHidden(cfg, name, on) {
  const t = new Set(cfg.groups[name]);
  if (on) { t.add(HIDDEN); t.add(PRIVATE); } else t.delete(HIDDEN);
  return { ...cfg, groups: { ...cfg.groups, [name]: [...t] } };
}

/**
 * Validate what the user typed into "new group name".
 *   {ok:true,  name}                  — add it
 *   {ok:false, reason:"empty"|"duplicate", name}  — ignore silently
 *   {ok:false, reason:"invalid",       name}      — tell the user
 */
export function checkNewGroupName(cfg, raw) {
  const name = String(raw ?? "").trim().toLowerCase();
  if (!name) return { ok: false, reason: "empty", name };
  if (has(cfg.groups, name)) return { ok: false, reason: "duplicate", name };
  if (!NAME_RE.test(name)) return { ok: false, reason: "invalid", name };
  return { ok: true, name };
}

export const invalidNameMessage = (name) =>
  `"${name}" isn't a valid group name — letters/digits/dashes/underscores, starting with a letter or digit.`;

export function addGroup(cfg, name) {
  return { ...cfg, groups: { ...cfg.groups, [name]: [] } };
}

/**
 * Remove a group and everything that points at it: its own rule, it as a
 * target in every other rule, and any folder default that assigns it.
 */
export function removeGroup(cfg, name) {
  const groups = { ...cfg.groups };
  delete groups[name];
  const rules = {};
  for (const [src, targets] of Object.entries(cfg.rules)) {
    if (src === name) continue;
    rules[src] = targets.filter((t) => t !== name);
  }
  return { ...cfg, groups, rules, folderDefaults: cfg.folderDefaults.filter((d) => d.group !== name) };
}

/** New empty folder default, pointing at the first group (or public). */
export function addFolderDefault(cfg) {
  const group = groupNames(cfg)[0] ?? "public";
  return { ...cfg, folderDefaults: [...cfg.folderDefaults, { folder: "", group }] };
}

export function setFolderDefault(cfg, i, patch) {
  return { ...cfg, folderDefaults: cfg.folderDefaults.map((d, j) => (j === i ? { ...d, ...patch } : d)) };
}

export function removeFolderDefault(cfg, i) {
  return { ...cfg, folderDefaults: cfg.folderDefaults.filter((_, j) => j !== i) };
}

/** Every folder path (and ancestor) in the vault, sorted — the datalist. */
export function folderCandidates(notes) {
  return [...new Set((notes ?? []).flatMap((n) => {
    const parts = n.path.split("/");
    return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
  }))].sort();
}

/** Flip one target ("*" = everything) in a group's rule. */
export function toggleRuleTarget(cfg, src, target) {
  const cur = cfg.rules[src] ?? [];
  const next = cur.includes(target) ? cur.filter((t) => t !== target) : [...cur, target];
  return { ...cfg, rules: { ...cfg.rules, [src]: next } };
}

/** A new rule starts as "itself + public", the engine's own default. */
export function addRule(cfg, group) {
  return { ...cfg, rules: { ...cfg.rules, [group]: [group, "public"] } };
}

export function removeRule(cfg, src) {
  const rules = { ...cfg.rules };
  delete rules[src];
  return { ...cfg, rules };
}

/** Groups that don't have a rule yet — the "+ link rule" picker. */
export const rulelessGroups = (cfg) => groupNames(cfg).filter((n) => !has(cfg.rules, n));
