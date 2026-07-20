// graphModel.js — the single, view-agnostic graph data model (issue #9).
//
// Both frontends (index.html — 3D cloud, classic.html — 2D graph) previously
// re-derived their node/edge lists and re-applied the group + hidden-folder
// visibility rule inside their own render paths. This module centralizes that
// work: given the raw notes/links and the already-policy-aware visibility
// inputs (the engine owns group policy; the caller passes the resolved
// hidden-group set and hidden folders), it returns one unified
// `{ nodes, edges, isVisible }` shape both renderers consume.
//
// Loaded as an ES module: `<script type="module">import { buildGraphModel }
// from "./graphModel.js";</script>`. It has no dependency on the Tauri/browser
// globals, so it can be `node --check`'d and unit-tested directly.
//
// Visibility rule (mirrors MindlinkUI.applyVisibility):
//   a note is hidden when its group is in `hiddenGroupSet` OR its path sits
//   under a `hiddenFolders` entry — unless that folder was explicitly
//   revealed via `revealedFolders`. An optional unified `filter`
//   ({ folder, tag, group }) further narrows what is shown.

/** True if `note` matches the unified filter `f` ({folder,tag,group}).
 *  Folder matching is recursive; "" means root-level notes only. */
export function noteMatchesFilter(note, f) {
  if (!f) return true;
  if (f.folder != null) {
    if (f.folder === "") { if (note.path.includes("/")) return false; }
    else if (!(note.path === f.folder || note.path.startsWith(f.folder + "/"))) return false;
  }
  if (f.tag && !(note.tags ?? []).includes(f.tag)) return false;
  if (f.group && (note.group ?? "public") !== f.group) return false;
  return true;
}

function folderHidden(path, hiddenFolders, revealedFolders) {
  for (const f of hiddenFolders) {
    if (path === f || path.startsWith(f + "/")) {
      // A folder explicitly revealed is NOT hidden even if it matches.
      if (!revealedFolders.includes(f)) return true;
    }
  }
  return false;
}

/**
 * Build the unified graph model.
 *
 * @param {Array} notes        raw note objects ({ path, group, tags, ... })
 * @param {Array} links        raw link objects ({ source, target })
 * @param {object} opts
 * @param {Set<string>}  [opts.hiddenGroupSet]  group names to hide
 * @param {string[]}    [opts.hiddenFolders]    folder paths to hide (recursive)
 * @param {string[]}    [opts.revealedFolders]  hiddenFolders entries to reveal
 * @param {object|null} [opts.filter]           unified {folder,tag,group} filter
 * @returns {{ nodes: Array, edges: Array, isVisible: (n:object)=>boolean }}
 *   nodes: [{ id: note.path, note }]
 *   edges: [{ a: sourceId, b: targetId }]  (only between two visible notes)
 *   isVisible(note): predicate for any raw note
 */
export function buildGraphModel(notes, links, {
  hiddenGroupSet = new Set(),
  hiddenFolders = [],
  revealedFolders = [],
  filter = null,
} = {}) {
  const isVisible = (n) => {
    if (hiddenGroupSet.has(n.group)) return false;
    if (folderHidden(n.path, hiddenFolders, revealedFolders)) return false;
    return noteMatchesFilter(n, filter);
  };

  const nodes = (notes ?? []).filter(isVisible).map((n) => ({ id: n.path, note: n }));
  const visIds = new Set(nodes.map((n) => n.id));
  const edges = (links ?? [])
    .filter((l) => visIds.has(l.source) && visIds.has(l.target))
    .map((l) => ({ a: l.source, b: l.target }));

  return { nodes, edges, isVisible };
}
