// approvalQueue.js — the ApprovalQueue controller (issue #8).
//
// Owns the two-tier approval pipeline's queue + file materialization:
//   - listApprovals / getApproval      : read the queue
//   - approve                          : write the approved file, index it,
//                                        wire links both directions, update
//                                        the master index (plan §4.2 step 5)
//   - updateApproval / discard         : revise / reject a pending draft
//   - approveMany / discardMany        : batch review
//
// Engine delegates these methods; no policy logic remains in Engine. The
// approve() body is reproduced verbatim from Engine; the Wikipedia-style
// inline-linking step calls inlineLinkBody (shared with autolinkNote) so the
// approved draft's first-mention links are realized before the file is written.
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { now } from "./util.js";
import { MASTER_INDEX } from "./indexer.js";
import {
  renderIndexLink,
  appendBacklink,
  normalizeTags,
  writeNoteFile,
} from "./vault/noteIO.js";
import { pathToWikilink, extractWikilinks, resolveWikilink } from "./vault/wikilink.js";
import { canLink, DEFAULT_GROUP, resolveGroup } from "./groups.js";
import { filterLinkableTerms, buildLinkTerms, linkGroupAllows, buildPathGroupMap, inlineLinkBody } from "./linker.js";

// Folder-index generator marker (mirrors engine.js). Only files carrying it
// are ever rewritten by regeneration; a hand-written index.md is never touched.
const FOLDER_INDEX_GENERATOR = "mindlink-folder-index";
const FOLDER_INDEX_GENERATORS = new Set([FOLDER_INDEX_GENERATOR, "vaultmind-folder-index"]);

function hydrateQueueRow(row) {
  return {
    ...row,
    proposed_tags: safeJson(row.proposed_tags, []),
    proposed_links: safeJson(row.proposed_links, []),
  };
}

function safeJson(text, fallback) {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
}

export class ApprovalQueue {
  /** @param {object} ctx shared engine context (vaultPath, db, groupsConfig, indexer, sync) */
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }

  listApprovals(status = "pending") {
    return this.db
      .prepare("SELECT * FROM approval_queue WHERE status = ? ORDER BY created_at DESC")
      .all(status)
      .map(hydrateQueueRow);
  }

  getApproval(id) {
    const row = this.db.prepare("SELECT * FROM approval_queue WHERE id = ?").get(id);
    return row ? hydrateQueueRow(row) : null;
  }

  /**
   * Core loop step 5 (plan Section 4.2): write the approved file, index it,
   * wire links both directions, update the master index.
   */
  approve(id) {
    const row = this.getApproval(id);
    if (!row) throw new Error(`No approval queue entry #${id}`);
    if (row.status !== "pending") throw new Error(`Entry #${id} is already '${row.status}'`);

    // Wikipedia-style linking: first mention of a known note's title/name in
    // the body becomes an inline [[link|term]]. Only links that never appear
    // in the text fall back to the ## Related section at the end.
    const { data: draftFm, content: draftBody } = matter(row.proposed_content);
    const notes = this.ctx.indexer.listNotes();

    // Link-group rules: the new note's group (frontmatter, else its folder's
    // default) decides which targets it may link to at all.
    const cfg = this.ctx.groupsConfig();
    const draftGroup = resolveGroup(cfg, row.proposed_path, typeof draftFm.group === "string" ? draftFm.group : null);
    const pathGroups = buildPathGroupMap(notes);

    const linkTargets = row.proposed_links.filter(
      (p) => fs.existsSync(path.join(this.vaultPath, p)) && linkGroupAllows(cfg, draftGroup, p, pathGroups)
    );
    const skipTargets = new Set(
      extractWikilinks(draftBody).map((t) => resolveWikilink(t, notes.map((n) => n.path))).filter(Boolean)
    );
    const terms = filterLinkableTerms(buildLinkTerms(notes, { excludePaths: [MASTER_INDEX] }), draftGroup, pathGroups, cfg);
    const { body: linkedBody, linked } = inlineLinkBody(draftBody, terms, { selfPath: row.proposed_path, skipTargets });
    const inlinedPaths = new Set(linked.map((l) => l.path));
    const relatedOnly = linkTargets.filter((p) => !inlinedPaths.has(p));
    let content = matter.stringify(linkedBody.replace(/^\n+/, ""), draftFm).trimEnd() + "\n";
    if (relatedOnly.length) {
      content += `\n## Related\n${relatedOnly.map((p) => `- [[${pathToWikilink(p)}]]`).join("\n")}\n`;
    }
    writeNoteFile(this.vaultPath, row.proposed_path, content);

    this.db.transaction(() => {
      const noteId = this.db
        .prepare("INSERT INTO notes (path, title, created_at, updated_at, status, grp) VALUES (?, ?, ?, ?, 'active', ?)")
        .run(row.proposed_path, row.proposed_title, now(), now(), draftGroup).lastInsertRowid;
      this.ctx.indexer.setTags(noteId, row.proposed_tags);

      const idByPath = (p) => this.db.prepare("SELECT id FROM notes WHERE path = ?").get(p)?.id;
      for (const target of linkTargets) {
        const targetId = idByPath(target);
        if (!targetId) continue;
        this.db
          .prepare("INSERT OR IGNORE INTO links (source_note_id, target_note_id, created_at) VALUES (?, ?, ?)")
          .run(noteId, targetId, now());
        // Backlink in both DB and the target file itself (plan Section 4.2
        // step 5) — but only when the target's group may link back.
        if (canLink(cfg, pathGroups.get(target) ?? DEFAULT_GROUP, draftGroup)) {
          this.db
            .prepare("INSERT OR IGNORE INTO links (source_note_id, target_note_id, created_at) VALUES (?, ?, ?)")
            .run(targetId, noteId, now());
          // Issue #57: the backlink rewrite is a content modification of the
          // target — snapshot it first so the change is reversible.
          this.ctx.versions?.snapshot(target, "approve");
          this.appendBacklink(target, row.proposed_path);
        }
      }
      this.db.prepare("UPDATE approval_queue SET status = 'approved' WHERE id = ?").run(id);
    })();
    // Issue #18 / #25: approve writes the note row + edges directly (bypassing
    // sync()), so drop the cached read-model; the next listNotes() recomputes.
    this.ctx.indexer.invalidate();

    // Folder indexes are navigation scaffolding, not content notes — hundreds
    // of them would drown the hand-curated master index.
    const { data: fm } = matter(row.proposed_content);
    if (!FOLDER_INDEX_GENERATORS.has(fm.generator)) this.addToMasterIndex(row.proposed_path);
    return { path: row.proposed_path, title: row.proposed_title, links: linkTargets };
  }

  /**
   * Revise a still-pending draft in place (plan Section 4.1: "accept, edit,
   * or reject"). Only touches the queue row — nothing is written to disk
   * until approve().
   */
  updateApproval(id, content) {
    const row = this.getApproval(id);
    if (!row) throw new Error(`No approval queue entry #${id}`);
    if (row.status !== "pending") throw new Error(`Entry #${id} is already '${row.status}'`);
    const { data } = matter(content);
    const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : row.proposed_title;
    const tags = data.tags !== undefined ? normalizeTags(data.tags) : row.proposed_tags;
    this.db
      .prepare("UPDATE approval_queue SET proposed_content = ?, proposed_title = ?, proposed_tags = ? WHERE id = ?")
      .run(content, title, JSON.stringify(tags), id);
    return this.getApproval(id);
  }

  discard(id) {
    const row = this.getApproval(id);
    if (!row) throw new Error(`No approval queue entry #${id}`);
    if (row.status !== "pending") throw new Error(`Entry #${id} is already '${row.status}'`);
    this.db.prepare("UPDATE approval_queue SET status = 'discarded' WHERE id = ?").run(id);
    return { id, path: row.proposed_path };
  }

  /**
   * Batch review (plan Section 5, Phase 4: "batch-review imported drafts
   * rather than one-by-one"). Just approve()/discard() looped with one bad
   * id not aborting the rest — same two-tier rules apply per item.
   */
  approveMany(ids) {
    const approved = [];
    const errors = [];
    for (const id of ids) {
      try {
        approved.push(this.approve(id));
      } catch (err) {
        errors.push({ id, error: err.message });
      }
    }
    return { approved, errors };
  }

  discardMany(ids) {
    const discarded = [];
    const errors = [];
    for (const id of ids) {
      try {
        discarded.push(this.discard(id));
      } catch (err) {
        errors.push({ id, error: err.message });
      }
    }
    return { discarded, errors };
  }

  /** Append a backlink to an existing note's "Related:" line (or add one). */
  appendBacklink(targetRelPath, newNoteRelPath) {
    return appendBacklink(this.vaultPath, targetRelPath, newNoteRelPath);
  }

  addToMasterIndex(newNoteRelPath) {
    const indexAbs = path.join(this.vaultPath, MASTER_INDEX);
    if (!fs.existsSync(indexAbs) || newNoteRelPath === MASTER_INDEX) return;
    const link = renderIndexLink(newNoteRelPath);
    let raw = fs.readFileSync(indexAbs, "utf-8");
    if (raw.includes(`[[${pathToWikilink(newNoteRelPath)}]]`)) return;

    const folder = newNoteRelPath.split("/")[0].toLowerCase();
    const lines = raw.trimEnd().split("\n");
    // Fuzzy match: heading contains the folder name or vice versa ("AI" ↔ "AI Security").
    const headingIdx = lines.findIndex((l) => {
      const m = l.match(/^##\s+(.+)$/);
      if (!m) return false;
      const h = m[1].toLowerCase();
      return h.includes(folder) || folder.includes(h);
    });
    if (headingIdx >= 0) {
      let end = headingIdx + 1;
      while (end < lines.length && !lines[end].startsWith("## ")) end++;
      while (end > headingIdx + 1 && lines[end - 1].trim() === "") end--;
      lines.splice(end, 0, link);
    } else {
      lines.push("", `## ${newNoteRelPath.split("/")[0]}`, link);
    }
    fs.writeFileSync(indexAbs, lines.join("\n") + "\n", "utf-8");
  }
}
