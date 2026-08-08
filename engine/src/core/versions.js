// versions.js — the Versions sub-controller (issue #57).
//
// Before every content modification of an EXISTING note (saveNote, editNote,
// approve's backlink targets), the engine snapshots the current file content
// into the note_versions table. Users can list versions, view one, and
// restore. Capped at 100 versions per note (oldest auto-pruned on insert).
//
// Snapshot lifecycle matches the two-tier model: snapshots are taken of
// existing notes being modified — never of new files, which enter through
// the approval queue instead. Frontmatter-only edits (setTags/setGroup) are
// excluded by design (issue #57 acceptance).
import fs from "node:fs";
import path from "node:path";
import { now } from "./util.js";
import { readFileRaw, writeNoteFile } from "./vault/noteIO.js";

const MAX_VERSIONS = 100;
const SOURCES = new Set(["manual", "ai-edit", "approve", "sync", "restore"]);

export class Versions {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }

  /**
   * Capture a snapshot of a note's CURRENT on-disk content.
   * No-op (returns null) when the file doesn't exist or isn't indexed.
   * Enforces the 100-per-note cap, pruning the oldest rows on insert.
   *
   * @param {string} relPath - vault-relative note path
   * @param {string} source - 'manual' | 'ai-edit' | 'approve' | 'sync' | 'restore'
   */
  snapshot(relPath, source) {
    if (!SOURCES.has(source)) {
      throw new Error(`Invalid snapshot source "${source}" (must be one of: ${[...SOURCES].join(", ")})`);
    }
    const abs = path.join(this.vaultPath, relPath);
    if (!fs.existsSync(abs)) return null;

    // A snapshot needs the note's id; reconcile first so freshly-added files
    // (never touched by a sync yet) are still snapshottable.
    let noteId = this.#noteId(relPath);
    if (noteId === null) {
      this.ctx.sync();
      noteId = this.#noteId(relPath);
    }
    if (noteId === null) return null; // not indexed (hidden/dot file) — nothing to attach to

    const content = readFileRaw(this.vaultPath, relPath);
    this.db
      .prepare("INSERT INTO note_versions (note_id, content, source, created_at) VALUES (?, ?, ?, ?)")
      .run(noteId, content, source, now());

    // Cap: keep the newest MAX_VERSIONS rows for this note.
    this.db
      .prepare(
        `DELETE FROM note_versions WHERE note_id = ? AND id NOT IN (
           SELECT id FROM note_versions WHERE note_id = ? ORDER BY id DESC LIMIT ${MAX_VERSIONS}
         )`
      )
      .run(noteId, noteId);

    return { path: relPath, source, id: this.db.prepare("SELECT last_insert_rowid() AS id").get().id };
  }

  /**
   * List versions for a note, newest first, with timestamps and source.
   * Content is excluded (use getVersion for a full body).
   * @param {string} relPath - vault-relative note path
   * @param {{limit?: number}} [opts]
   */
  listVersions(relPath, { limit = 50 } = {}) {
    const noteId = this.#noteId(relPath);
    if (noteId === null) return [];
    return this.db
      .prepare(
        `SELECT id, source, created_at
           FROM note_versions WHERE note_id = ?
          ORDER BY id DESC LIMIT ?`
      )
      .all(noteId, limit);
  }

  /** Full content of one version (with the note path for context). */
  getVersion(id) {
    const row = this.db
      .prepare(
        `SELECT v.id, v.note_id, n.path, v.content, v.source, v.created_at
           FROM note_versions v JOIN notes n ON n.id = v.note_id
          WHERE v.id = ?`
      )
      .get(id);
    if (!row) throw new Error(`No such version #${id}`);
    return row;
  }

  /**
   * Restore a note to the content of an earlier version: writes the old
   * content back over the file and snapshots the CURRENT content first
   * (source='restore') so the restoration itself is reversible.
   */
  restoreVersion(id) {
    const version = this.getVersion(id);
    // Snapshot current content BEFORE overwriting (so restore is undoable).
    this.snapshot(version.path, "restore");
    writeNoteFile(this.vaultPath, version.path, version.content);
    this.ctx.sync();
    return { id, path: version.path, restored: true };
  }

  #noteId(relPath) {
    return this.db.prepare("SELECT id FROM notes WHERE path = ?").get(relPath)?.id ?? null;
  }
}
