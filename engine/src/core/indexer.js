// indexer.js — the Indexer seam.
//
// Issue #7: pull Engine.sync()'s implicit side-effects into a standalone,
// injectable module. The Engine no longer owns the reconcile loop; it builds
// (or accepts) an Indexer and delegates `sync()` to it. Everything here is
// pure index bookkeeping — no AI adapter is ever touched.
//
// The Indexer owns:
//   - sync()           : reconcile + apply linkmap (re-run reconcile if the
//                        linkmap changed anything), returning a merged result.
//   - #reconcile()     : rebuild notes/links/tags from the vault's .md files
//                        (files win; unreadable files are skipped, not fatal).
//   - #applyLinkmap()  : inline linkmap.md rules into notes first-mention.
//   - listNotes()      : read active notes (+tags) from the index.
//   - #setTags()       : write a note's tags (idempotent).
//
// It is constructed with exactly the dependencies it needs so a unit test can
// drive Indexer.sync() against a better-sqlite fixture without a full Engine.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  parseNote,
  readFileRaw,
  writeNoteFile,
} from "./vault/noteIO.js";
import { listMarkdownFiles } from "./vault/walk.js";
import { splitFrontmatter } from "./vault/frontmatter.js";
import { extractWikilinks, resolveWikilink, isWikilinkable } from "./vault/wikilink.js";
import { validateNote } from "./vault/validate.js";
import {
  parseLinkmap,
  inlineLinkBody,
  buildPathGroupMap,
  filterLinkableTerms,
} from "./linker.js";
import { GROUPS_FILE, resolveGroup, DEFAULT_GROUP } from "./groups.js";

// Shared index-path constants. These live here (not in engine.js) so the
// Indexer is the single source of truth for "which files are index plumbing"
// and Engine imports them back from this module.
export const MASTER_INDEX = "Index/index.md";
export const LINKMAP_FILE = "linkmap.md";
export { GROUPS_FILE };

function now() {
  return new Date().toISOString();
}

export class Indexer {
  /**
   * @param {object} ctx
   * @param {string} ctx.vaultPath        resolved vault root
   * @param {import("../../db/index.js").Database} ctx.db   open better-sqlite db
   * @param {() => import("./groups.js").GroupsConfig} ctx.groupsConfig
   *        returns parsed groups.md (Engine passes its cached getter so a
   *        single sync()/operation parses groups.md at most once)
   * @param {object} ctx.settings         engine settings (needs revealedFolders)
   * @param {() => string} [ctx.now]      timestamp source (injectable for tests)
   */
  constructor({ vaultPath, db, groupsConfig, settings, now: nowFn = now }) {
    this.vaultPath = vaultPath;
    this.db = db;
    this.groupsConfig = groupsConfig;
    this.settings = settings;
    this._now = nowFn;
    // Issue #18 caches (additive, never part of any external contract):
    this._vaultFingerprint = null;  // last disk-state fingerprint (short-circuit)
    this._lastResult = null;        // cached sync() result when nothing moved
    this._notesCache = null;        // listNotes() result, invalidated at sync
  }

  /**
   * Reconcile the SQLite index against the vault's actual .md files
   * (files win), then apply the linkmap's deterministic inline links. If the
   * linkmap rewrote any notes, re-reconcile so the resulting [[links]] are
   * captured in the edge table. Returns a merged result for callers that
   * print "synced N notes, M links, R removed (+linkmap applied)".
   */
  sync() {
    // Issue #18 / #19: vault-level short-circuit. Compute a cheap fingerprint
    // of the disk state (per-file mtime:size, no parse) and return the cached
    // result when nothing moved. The interface polls /api/graph every few
    // seconds; an idle vault therefore costs essentially nothing. Any change
    // to any indexed file (including linkmap.md being edited, which
    // applyLinkmap may rewrite) flips the fingerprint and forces a real
    // reconcile — so "files win" is fully preserved.
    const vaultFp = this.#vaultFingerprint();
    if (vaultFp !== null && vaultFp === this._vaultFingerprint && this._lastResult) {
      // Nothing moved on disk: report a zero-diff result (the notes/links
      // counts are unchanged) so callers can assert "idle re-sync does no work"
      // without us re-walking or re-parsing anything.
      return { ...this._lastResult, reparsed: 0, edgesRebuilt: 0, removed: 0, linkmap: 0 };
    }
    let result = this.#reconcile();
    const linkmap = this.#applyLinkmap();
    if (linkmap.changed > 0) result = this.#reconcile();
    result = { ...result, linkmap: linkmap.changed };
    // Refresh caches from the *post-reconcile* disk state so a subsequent
    // short-circuited sync returns a consistent result.
    this._vaultFingerprint = this.#vaultFingerprint();
    this._lastResult = result;
    return result;
  }

  /** Cheap disk-state fingerprint: sorted "mtimeMs:size" per indexed path. */
  #vaultFingerprint() {
    const revealed = new Set(this.settings.revealedFolders ?? []);
    const parts = [];
    for (const p of listMarkdownFiles(this.vaultPath, { revealed })) {
      try {
        const s = fs.statSync(path.join(this.vaultPath, p));
        parts.push(`${p}:${s.mtimeMs}:${s.size}`);
      } catch {
        parts.push(`${p}:missing`);
      }
    }
    if (!parts.length) return null;
    parts.sort();
    return parts.join("|");
  }

  #reconcile() {
    const groupsCfg = this.groupsConfig();
    const revealed = new Set(this.settings.revealedFolders ?? []);
    // Walk + stat every .md (cheap, no parse). We fingerprint on mtime:size and
    // parse/upsert/re-derive edges only for notes whose fingerprint moved or
    // that are new — vanished notes are still dropped (files win). See #18/#19.
    const onDisk = new Map(); // path -> { stat, note?, parsed? }
    let reparsed = 0;
    for (const p of listMarkdownFiles(this.vaultPath, { revealed })) {
      // At filesystem scale, files can be unreadable or vanish mid-walk —
      // skip them rather than aborting the whole sync. Malformed notes
      // (broken shape) are also skipped, never fatal.
      let note, s;
      try {
        s = fs.statSync(path.join(this.vaultPath, p));
        note = parseNote(this.vaultPath, p);
      } catch {
        continue;
      }
      const check = validateNote(note, p);
      if (!check.ok) {
        console.warn(`Skipping malformed note ${p}: ${check.errors.join("; ")}`);
        continue;
      }
      const fp = `${s.mtimeMs}:${s.size}`;
      onDisk.set(p, { stat: s, note, fp });
    }

    const result = this.db.transaction(() => {
      // Known rows carry their current fingerprint so we can skip the
      // unchanged ones entirely (no re-parse, no re-upsert, no edge rebuild).
      const known = this.db
        .prepare("SELECT id, path, fingerprint FROM notes")
        .all();
      const knownByPath = new Map(known.map((r) => [r.path, r]));
      const parsedPaths = [...onDisk.keys()];
      let removed = 0;
      for (const row of known) {
        if (!onDisk.has(row.path)) {
          this.db.prepare("DELETE FROM notes WHERE id = ?").run(row.id);
          removed++;
        }
      }

      // Issue #18 / #30: resolve each tag name -> id once per sync.
      const tagIdCache = new Map(
        this.db.prepare("SELECT id, name FROM tags").all().map((t) => [t.name, t.id])
      );

      const changedIds = []; // notes (re)parsed this pass -> edges + FTS rebuild
      const idByPath = new Map(
        this.db.prepare("SELECT id, path FROM notes").all().map((r) => [r.path, r.id])
      );
      for (const [p, entry] of onDisk) {
        const { note, fp } = entry;
        const existing = knownByPath.get(p);
        // Skip entirely when the fingerprint is unchanged since last sync.
        if (existing && existing.fingerprint === fp) {
          idByPath.set(p, existing.id);
          continue;
        }
        reparsed++;
        const grp = resolveGroup(groupsCfg, note.path, note.fmGroup);
        const contentHash = crypto.createHash("sha1").update(note.content).digest("hex");
        let noteId;
        if (existing) {
          this.db
            .prepare(
              "UPDATE notes SET title = ?, updated_at = ?, status = 'active', grp = ?, fingerprint = ?, content_hash = ? WHERE id = ?"
            )
            .run(note.title, note.updated, grp, fp, contentHash, existing.id);
          noteId = existing.id;
        } else {
          noteId = this.db
            .prepare(
              "INSERT INTO notes (path, title, created_at, updated_at, status, grp, fingerprint, content_hash) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)"
            )
            .run(note.path, note.title, note.created, note.updated, grp, fp, contentHash)
            .lastInsertRowid;
        }
        this.setTags(noteId, note.tags, tagIdCache);
        idByPath.set(p, noteId);
        changedIds.push(noteId);
      }

      // Issue #18 / #21: rebuild edges ONLY for notes whose wikilink-bearing
      // content changed (the same notes the fingerprint flagged). Targets may
      // be unchanged notes, so resolution uses the full idByPath map. Replacing
      // the old `DELETE FROM links` + full re-insert on every sync.
      let links = 0;
      if (changedIds.length) {
        this.db
          .prepare(`DELETE FROM links WHERE source_note_id IN (${changedIds.map(() => "?").join(",")})`)
          .run(...changedIds);
        const insertLink = this.db.prepare(
          "INSERT OR IGNORE INTO links (source_note_id, target_note_id, created_at) VALUES (?, ?, ?)"
        );
        // Issue #18 / #29: resolve each wikilink against a built-once map.
        const wikilinkMap = new Map(onDisk.size ? [...idByPath] : []);
        for (const [p, entry] of onDisk) {
          const existing = knownByPath.get(p);
          if (existing && existing.fingerprint === entry.fp) continue; // unchanged
          const id = idByPath.get(p);
          for (const target of extractWikilinks(entry.note.content)) {
            const targetPath = resolveWikilink(target, parsedPaths);
            if (targetPath && targetPath !== p) {
              const tId = idByPath.get(targetPath);
              if (tId) {
                insertLink.run(id, tId, this._now());
                links++;
              }
            }
          }
        }
      }

      // Issue #18 / #24: FTS5 is a cache; re-index only changed notes.
      this.#reindexFts(changedIds, idByPath);

      return { notes: onDisk.size, links, removed, reparsed, edgesRebuilt: links };
    })();
    this._notesCache = null; // invalidate the read-model cache
    return result;
  }

  /** Re-index changed notes into the FTS5 table; a no-op if FTS5 is absent. */
  #reindexFts(changedIds, idByPath) {
    if (!changedIds.length) return;
    let stmt;
    try {
      this.db.prepare("DELETE FROM notes_fts WHERE note_id IN (" + changedIds.map(() => "?").join(",") + ")").run(...changedIds);
      stmt = this.db.prepare(
        "INSERT INTO notes_fts (note_id, title, path, tags, body) VALUES (?, ?, ?, ?, ?)"
      );
    } catch {
      return; // FTS5 not available in this build — search falls back to scan.
    }
    // Re-read raw bodies for changed notes (FTS needs the rendered text).
    for (const [p, id] of idByPath) {
      if (!changedIds.includes(id)) continue;
      try {
        const raw = readFileRaw(this.vaultPath, p);
        const { content: body } = splitFrontmatter(raw);
        const row = this.db.prepare("SELECT COALESCE(GROUP_CONCAT(t.name, ' '), '') AS tags FROM notes n LEFT JOIN note_tags nt ON nt.note_id = n.id LEFT JOIN tags t ON t.id = nt.tag_id WHERE n.id = ?").get(id);
        stmt.run(id, p, p, row?.tags ?? "", body);
      } catch {}
    }
  }
  #applyLinkmap() {
    const lmAbs = path.join(this.vaultPath, LINKMAP_FILE);
    if (!fs.existsSync(lmAbs)) return { changed: 0, entries: 0 };
    const entries = parseLinkmap(fs.readFileSync(lmAbs, "utf-8"));
    if (!entries.length) return { changed: 0, entries: 0 };

    const notes = this.listNotes();
    const allPaths = notes.map((n) => n.path);
    const seen = new Set();
    const terms = [];
    for (const e of entries) {
      const target = resolveWikilink(e.target, allPaths);
      const key = e.term.toLowerCase();
      if (!target || !isWikilinkable(target) || e.term.length < 2 || seen.has(key)) continue;
      seen.add(key);
      terms.push({ term: e.term, path: target });
    }
    if (!terms.length) return { changed: 0, entries: entries.length };
    terms.sort((a, b) => b.term.length - a.term.length);

    // Link-group rules apply here too: a rule can only place a link in notes
    // whose group is allowed to link to the rule's target.
    const cfg = this.groupsConfig();
    const pathGroups = buildPathGroupMap(notes);

    let changed = 0;
    for (const note of notes) {
      if (note.path === LINKMAP_FILE || note.path === MASTER_INDEX || note.path === GROUPS_FILE) continue;
      let raw;
      try {
        raw = readFileRaw(this.vaultPath, note.path);
      } catch {
        continue;
      }
      const { frontmatter, body } = splitFrontmatter(raw);
      const skipTargets = new Set(
        extractWikilinks(body).map((t) => resolveWikilink(t, allPaths)).filter(Boolean)
      );
      const eligible = filterLinkableTerms(terms, note.group ?? DEFAULT_GROUP, pathGroups, cfg);
      const { body: linkedBody, linked } = inlineLinkBody(body, eligible, { selfPath: note.path, skipTargets });
      if (linked.length) {
        writeNoteFile(this.vaultPath, note.path, frontmatter + linkedBody);
        changed++;
      }
    }
    return { changed, entries: entries.length };
  }

  /**
   * List notes from the index, optionally filtered by status.
   * @param {object} [opts]
   * @param {string} [opts.status] - 'active' (default), 'archived', 'trashed', or omit for all
   */
  listNotes({ status } = {}) {
    // Cache only the explicit active filter. Omitting status means ALL
    // notes (per the doc below) — a bare call must never serve the
    // active-only cache, or scanTasks({all}) would miss archived/trashed.
    if (status === 'active') {
      if (this._notesCache) return this._notesCache;
    }
    const where = status ? "WHERE n.status = ?" : "";
    const rows = this.db
      .prepare(
        `SELECT n.id, n.path, n.title, n.status, n.pinned, n.color, COALESCE(n.grp, 'public') AS grp,
                COALESCE(GROUP_CONCAT(t.name, ','), '') AS tags
           FROM notes n
           LEFT JOIN note_tags nt ON nt.note_id = n.id
           LEFT JOIN tags t ON t.id = nt.tag_id
          ${where}
          GROUP BY n.id ORDER BY n.path`
      )
      .all(...(status ? [status] : []));
    const result = rows.map(({ grp, ...r }) => ({
      ...r,
      group: grp,
      tags: r.tags ? r.tags.split(",") : [],
    }));
    if (status === 'active') {
      this._notesCache = result;
    }
    return result;
  }

  /** Drop cached read-model state. Call after any direct index mutation. */
  invalidate() {
    this._notesCache = null;
  }

  setTags(noteId, tags, tagIdCache) {
    this.db.prepare("DELETE FROM note_tags WHERE note_id = ?").run(noteId);
    // Issue #18 / #30: a passed-in name->id map avoids a SELECT per tag.
    const resolveTag = (name) => {
      if (tagIdCache && tagIdCache.has(name)) return tagIdCache.get(name);
      this.db.prepare("INSERT OR IGNORE INTO tags (name) VALUES (?)").run(name);
      const { id } = this.db.prepare("SELECT id FROM tags WHERE name = ?").get(name);
      if (tagIdCache) tagIdCache.set(name, id);
      return id;
    };
    for (const tag of tags) {
      const id = resolveTag(tag);
      this.db.prepare("INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)").run(noteId, id);
    }
  }
}
