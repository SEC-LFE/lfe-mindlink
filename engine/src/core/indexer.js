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
import {
  listMarkdownFiles,
  parseNote,
  readFileRaw,
  splitFrontmatter,
  writeNoteFile,
  extractWikilinks,
  resolveWikilink,
  isWikilinkable,
} from "./vault.js";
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
  }

  /**
   * Reconcile the SQLite index against the vault's actual .md files
   * (files win), then apply the linkmap's deterministic inline links. If the
   * linkmap rewrote any notes, re-reconcile so the resulting [[links]] are
   * captured in the edge table. Returns a merged result for callers that
   * print "synced N notes, M links, R removed (+linkmap applied)".
   */
  sync() {
    let result = this.#reconcile();
    const linkmap = this.#applyLinkmap();
    if (linkmap.changed > 0) result = this.#reconcile();
    return { ...result, linkmap: linkmap.changed };
  }

  #reconcile() {
    const groupsCfg = this.groupsConfig();
    const revealed = new Set(this.settings.revealedFolders ?? []);
    const files = [];
    const parsed = [];
    for (const p of listMarkdownFiles(this.vaultPath, { revealed })) {
      // At filesystem scale, files can be unreadable or vanish mid-walk —
      // skip them rather than aborting the whole sync.
      try {
        parsed.push(parseNote(this.vaultPath, p));
        files.push(p);
      } catch {}
    }

    const result = this.db.transaction(() => {
      const known = this.db.prepare("SELECT id, path FROM notes").all();
      const onDisk = new Set(files);
      let removed = 0;
      for (const row of known) {
        if (!onDisk.has(row.path)) {
          this.db.prepare("DELETE FROM notes WHERE id = ?").run(row.id);
          removed++;
        }
      }

      for (const note of parsed) {
        const grp = resolveGroup(groupsCfg, note.path, note.fmGroup);
        const existing = this.db.prepare("SELECT id FROM notes WHERE path = ?").get(note.path);
        let noteId;
        if (existing) {
          this.db
            .prepare("UPDATE notes SET title = ?, updated_at = ?, status = 'active', grp = ? WHERE id = ?")
            .run(note.title, note.updated, grp, existing.id);
          noteId = existing.id;
        } else {
          noteId = this.db
            .prepare("INSERT INTO notes (path, title, created_at, updated_at, status, grp) VALUES (?, ?, ?, ?, 'active', ?)")
            .run(note.path, note.title, note.created, note.updated, grp).lastInsertRowid;
        }
        this.setTags(noteId, note.tags);
      }

      // Rebuild all edges from the files' [[wikilinks]].
      this.db.prepare("DELETE FROM links").run();
      const idByPath = new Map(
        this.db.prepare("SELECT id, path FROM notes").all().map((r) => [r.path, r.id])
      );
      let links = 0;
      const insertLink = this.db.prepare(
        "INSERT OR IGNORE INTO links (source_note_id, target_note_id, created_at) VALUES (?, ?, ?)"
      );
      for (const note of parsed) {
        for (const target of extractWikilinks(note.content)) {
          const targetPath = resolveWikilink(target, files);
          if (targetPath && targetPath !== note.path) {
            insertLink.run(idByPath.get(note.path), idByPath.get(targetPath), this._now());
            links++;
          }
        }
      }
      return { notes: parsed.length, links, removed };
    })();
    return result;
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

  listNotes() {
    return this.db
      .prepare(
        `SELECT n.id, n.path, n.title, COALESCE(n.grp, 'public') AS grp,
                COALESCE(GROUP_CONCAT(t.name, ','), '') AS tags
           FROM notes n
           LEFT JOIN note_tags nt ON nt.note_id = n.id
           LEFT JOIN tags t ON t.id = nt.tag_id
          WHERE n.status = 'active'
          GROUP BY n.id ORDER BY n.path`
      )
      .all()
      .map(({ grp, ...r }) => ({ ...r, group: grp, tags: r.tags ? r.tags.split(",") : [] }));
  }

  setTags(noteId, tags) {
    this.db.prepare("DELETE FROM note_tags WHERE note_id = ?").run(noteId);
    for (const tag of tags) {
      this.db.prepare("INSERT OR IGNORE INTO tags (name) VALUES (?)").run(tag);
      const { id } = this.db.prepare("SELECT id FROM tags WHERE name = ?").get(tag);
      this.db.prepare("INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)").run(noteId, id);
    }
  }
}
