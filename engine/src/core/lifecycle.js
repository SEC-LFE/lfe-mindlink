// lifecycle.js — the Lifecycle sub-controller (issue #58).
//
// Owns note status transitions (active ↔ archived ↔ trashed), trash
// listing, and permanent deletion. Engine delegates; no lifecycle policy
// lives in Engine.
import fs from "node:fs";
import path from "node:path";

const VALID_STATUSES = new Set(["active", "archived", "trashed"]);

export class Lifecycle {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }

  /**
   * Set the status of an existing note. Only metadata — the .md file
   * on disk is never touched. Throws on invalid status or missing note.
   */
  setNoteStatus(relPath, status) {
    if (!VALID_STATUSES.has(status)) {
      throw new Error(`Invalid status "${status}". Must be one of: ${[...VALID_STATUSES].join(", ")}`);
    }
    const note = this.db.prepare("SELECT id, status FROM notes WHERE path = ?").get(relPath);
    if (!note) throw new Error(`No such note: ${relPath}`);
    if (note.status === status) return { path: relPath, status };

    this.db.prepare("UPDATE notes SET status = ? WHERE id = ?").run(status, note.id);
    this.ctx.indexer.invalidate();
    if (this.ctx.emit) this.ctx.emit("note-status-changed", { path: relPath, status });
    return { path: relPath, status };
  }

  /**
   * List trashed notes with their tags and group metadata.
   */
  listTrash() {
    const rows = this.db
      .prepare(
        `SELECT n.id, n.path, n.title, COALESCE(n.grp, 'public') AS grp,
                COALESCE(GROUP_CONCAT(t.name, ','), '') AS tags
           FROM notes n
           LEFT JOIN note_tags nt ON nt.note_id = n.id
           LEFT JOIN tags t ON t.id = nt.tag_id
          WHERE n.status = 'trashed'
          GROUP BY n.id ORDER BY n.path`
      )
      .all();
    return rows.map(({ grp, ...r }) => ({
      ...r,
      group: grp,
      tags: r.tags ? r.tags.split(",") : [],
    }));
  }
  /**
   * Permanently delete all trashed notes from disk and re-index.
   */
  emptyTrash() {
    const trashed = this.listTrash();
    for (const note of trashed) {
      const abs = path.join(this.vaultPath, note.path);
      try { fs.unlinkSync(abs); } catch {}
    }
    this.ctx.sync();
    return { removed: trashed.length };
  }
  /**
   * Pin or unpin a note. Index-only — the .md file is never touched.
   * @param {string} relPath
   * @param {boolean} pinned — true to pin, false to unpin
   */
  pinNote(relPath, pinned) {
    const note = this.db.prepare("SELECT id, pinned FROM notes WHERE path = ?").get(relPath);
    if (!note) throw new Error(`No such note: ${relPath}`);
    const val = pinned ? 1 : 0;
    if (note.pinned === val) return { path: relPath, pinned: !!val };

    this.db.prepare("UPDATE notes SET pinned = ? WHERE id = ?").run(val, note.id);
    this.ctx.indexer.invalidate();
    if (this.ctx.emit) this.ctx.emit("note-changed", relPath);
    return { path: relPath, pinned: !!val };
  }
  /**
   * Set a note's color. Index-only — the .md file is never touched.
   * @param {string} relPath
   * @param {string|null} color — CSS color string, or null to clear
   */
  setNoteColor(relPath, color) {
    if (color !== null && (typeof color !== "string" || !color.trim())) {
      throw new Error("color must be a CSS color string or null");
    }
    const val = color ? color.trim() : null;
    const note = this.db.prepare("SELECT id, color FROM notes WHERE path = ?").get(relPath);
    if (!note) throw new Error(`No such note: ${relPath}`);
    if (note.color === val) return { path: relPath, color: val };

    this.db.prepare("UPDATE notes SET color = ? WHERE id = ?").run(val, note.id);
    this.ctx.indexer.invalidate();
    if (this.ctx.emit) this.ctx.emit("note-changed", relPath);
    return { path: relPath, color: val };
  }
}
