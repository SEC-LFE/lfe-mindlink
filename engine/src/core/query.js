// query.js — the Query (read) controller (issue #17).
//
// Owns the two read-side paths that used to carry real policy inside the
// Engine facade: full-text search (scoring, hidden-group/hidden-folder
// filtering, per-file reading) and the graph read-model assembly (SQL join,
// folder enumeration, serialization). Engine.search / Engine.getGraph are
// now thin delegates, identical in shape to the other sub-controller
// delegations (issue #8). The module is constructed with the same ctx the
// other controllers receive, so query logic is exercisable directly through
// Query without standing up the full engine.
import { readFileRaw } from "./vault/noteIO.js";
import { listAllFolders } from "./vault/walk.js";
import { extractWikilinks, resolveWikilink } from "./vault/wikilink.js";
import { isHiddenGroup, DEFAULT_GROUP, serializeGroups } from "./groups.js";

export class Query {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }

  /**
   * Full-text search across the vault. Reads the actual .md files (they are
   * the source of truth) rather than the index, so content edited directly in
   * Obsidian is searchable immediately. Fine at personal-vault scale.
   *
   * @param {object} [opts]
   *   - hidden: when false, drop results in hidden groups or hidden folders
   *     (the engine owns group policy — issue #9 moved this filter here from
   *     the client, which used to re-implement it against the returned graph).
   */
  search(query, { hidden = true, status = 'active' } = {}) {
    this.ctx.sync();
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hideFolders = hidden ? [] : (this.ctx.settings.hiddenFolders ?? []);
    const cfg = hidden ? null : this.ctx.groupsConfig();
    const isHidden = (r) =>
      (cfg && isHiddenGroup(cfg, r.group ?? DEFAULT_GROUP)) ||
      hideFolders.some((f) => f && (r.path === f || r.path.startsWith(f + "/")));

    // Issue #18 / #24: FTS5-backed candidate selection. The index is a cache
    // over the notes' rendered text; it returns the matching note_ids ranked
    // by bm25. We then apply the SAME per-note scoring/line-window logic as
    // before over those candidates only — so the returned shape and ranking
      const match = q.split(/\s+/).map((t) => `"${t.replace(/"/g, "")}"`).join(" ");
    let candidatePaths = null;
    try {
      const rows = this.db
        .prepare(
          `SELECT n.path AS path
             FROM notes_fts f JOIN notes n ON n.id = f.note_id
            WHERE f MATCH ? AND n.status = ?
            ORDER BY bm25(f)`
        )
        .all(match, status);
      candidatePaths = new Set(rows.map((r) => r.path));
    } catch {
      candidatePaths = null; // FTS5 absent — full scan below
    }

    const results = [];
    for (const note of this.ctx.indexer.listNotes({ status })) {
      if (candidatePaths && !candidatePaths.has(note.path)) continue;
      if (!hidden && isHidden(note)) continue;
      const raw = readFileRaw(this.vaultPath, note.path);
      let score = 0;
      const matches = [];
      if (note.title.toLowerCase().includes(q)) score += 5;
      if (note.path.toLowerCase().includes(q)) score += 3;
      for (const tag of note.tags) if (tag.includes(q)) score += 3;
      const lines = raw.split("\n");
      for (let i = 0; i < lines.length && matches.length < 3; i++) {
        const idx = lines[i].toLowerCase().indexOf(q);
        if (idx === -1) continue;
        // Trim long lines to a window around the first hit.
        const start = Math.max(0, idx - 40);
        matches.push({ line: i + 1, text: lines[i].trim().slice(Math.max(0, start - 0), start + 120).trim() });
        score += 1;
      }
      if (score > 0) results.push({ path: note.path, title: note.title, tags: note.tags, group: note.group, pinned: note.pinned, score, matches });
    }
    return results.sort((a, b) => {
      // Pinned first, then by score descending
      if (a.pinned !== b.pinned) return (b.pinned || 0) - (a.pinned || 0);
      return b.score - a.score;
    });
  }

  /** Everything the interface's graph view needs, in one call. */
  getGraph({ status = 'active' } = {}) {
    this.ctx.sync();
    let notes = this.ctx.indexer.listNotes({ status });
    // Pinned notes sort first
    notes = [...notes].sort((a, b) => (b.pinned || 0) - (a.pinned || 0));
    const links = this.db
      .prepare(
        `SELECT s.path AS source, t.path AS target
           FROM links l
           JOIN notes s ON s.id = l.source_note_id
           JOIN notes t ON t.id = l.target_note_id`
      )
      .all();
    const pending = this.ctx.approvals.listApprovals("pending");
    const revealed = new Set(this.ctx.settings.revealedFolders ?? []);
    return {
      notes,
      links,
      pending,
      groups: serializeGroups(this.ctx.groupsConfig()),
      counts: { notes: notes.length, links: links.length, pending: pending.length },
      folders: listAllFolders(this.vaultPath, { revealed }).filter((f) => f !== ""),
      hiddenFolders: this.ctx.settings.hiddenFolders ?? [],
      revealedFolders: this.ctx.settings.revealedFolders ?? [],
    };
  }

  /** Unlinked mentions from the query layer: existing note bodies that
   *  contain [[wikilinks]] without a corresponding indexed edge. */
  unlinkedMentions() {
    const notes = this.ctx.indexer.listNotes();
    const links = this.db
      .prepare(
        `SELECT s.path AS source, t.path AS target
           FROM links l
           JOIN notes s ON s.id = l.source_note_id
           JOIN notes t ON t.id = l.target_note_id`
      )
      .all();
    const linkTargets = new Set(links.map((l) => l.target));

    const allPaths = notes.map((n) => n.path);
    const out = [];
    for (const note of notes) {
      const raw = readFileRaw(this.vaultPath, note.path);
      const targets = extractWikilinks(raw)
        .map((rawT) => resolveWikilink(rawT, allPaths))
        .filter(Boolean);
      for (const target of targets) {
        if (!linkTargets.has(target)) out.push({ source: note.path, target });
      }
    }
    return out;
  }

}

