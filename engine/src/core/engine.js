// LFE Mindlink core engine: every interface (CLI, HTTP bridge for the desktop
// app) calls these same functions — no logic is duplicated per interface
// (plan Section 4.1 "Interfaces").
//
// Two-tier approval model (plan Section 4.3, non-negotiable):
//   - creating a NEW file always goes through approval_queue first
//   - edits to EXISTING files apply immediately, no queue
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { openDb } from "../../db/index.js";
import { getAdapter } from "../ai/index.js";
import { proposeLinks, inlineLinkBody, buildLinkTerms, filterLinkableTerms, buildPathGroupMap } from "./linker.js";
import { Indexer, MASTER_INDEX, LINKMAP_FILE } from "./indexer.js";
import { ApprovalQueue } from "./approvalQueue.js";
import { Groups } from "./groupsController.js";
import { Settings } from "./settingsController.js";
import { Ingest } from "./ingest.js";
import { FolderIndexer } from "./folderIndexer.js";
import { embed, packVector } from "./embeddings.js";
import { draftNotePrompt, editNotePrompt, chatIntentPrompt, ingestNotePrompt } from "./prompts.js";
import { stripFences } from "./util.js";
import { loadSettings } from "./settings.js";
import { isAiRestricted, serializeGroups } from "./groups.js";
import {
  listAllFolders,
  extractWikilinks,
  resolveWikilink,
  readFileRaw,
  writeNoteFile,
  splitFrontmatter,
  setFrontmatterField,
  normalizeTags,
} from "./vault.js";

export class Engine {
  /**
   * @param {string} vaultPath
   * @param {{adapter?: import("../ai/adapter.js").AIAdapter, indexer?: object}} [opts]
   *   - adapter: inject an adapter for tests; otherwise resolved from config
   *     via getAdapter() on first AI call.
   *   - indexer: issue #7 — inject an Indexer for tests; otherwise the real
   *     one is built internally.
   */
  constructor(vaultPath, { adapter, indexer } = {}) {
    this.vaultPath = path.resolve(vaultPath);
    if (!fs.existsSync(this.vaultPath) || !fs.statSync(this.vaultPath).isDirectory()) {
      throw new Error(`Vault directory not found: ${this.vaultPath}`);
    }
    // Data dir renamed .vaultmind -> .mindlink; migrate old vaults in place.
    const legacyDir = path.join(this.vaultPath, ".vaultmind");
    const dataDir = path.join(this.vaultPath, ".mindlink");
    if (fs.existsSync(legacyDir) && !fs.existsSync(dataDir)) {
      try { fs.renameSync(legacyDir, dataDir); } catch {}
    }
    this.dbPath = path.join(dataDir, "index.sqlite");
    this.db = openDb(this.dbPath);
    this.settings = loadSettings(this.vaultPath);
    this._adapter = adapter ?? null;
    // Indexer seam (issue #7): the reconcile loop lives in Indexer, not here.
    // Default to the real one; tests inject a stub via { indexer }.
    this.indexer = indexer ?? new Indexer({
      vaultPath: this.vaultPath,
      db: this.db,
      groupsConfig: () => this.groupsConfig(),
      settings: this.settings,
    });

    // Issue #8: shared context for the sub-controllers. Each controller reads
    // the engine's live state (vaultPath, db, settings, adapter, etc.) through
    // these getters, so delegation never copies policy logic into Engine.
    const engine = this;
    const ctx = {
      get vaultPath() { return engine.vaultPath; },
      get db() { return engine.db; },
      get settings() { return engine.settings; },
      set settings(v) { engine.settings = v; },
      get engine() { return engine; },
      adapter: () => engine.adapter(),
      ensureEmbeddings: () => engine.ensureEmbeddings(),
      groupsConfig: () => engine.groupsConfig(),
      indexer: this.indexer,
      sync: () => engine.sync(),
    };
    this.groups = new Groups(ctx);
    this.approvals = new ApprovalQueue(ctx);
    this.settingsCtl = new Settings(ctx);
    this.folders = new FolderIndexer(ctx);
    this.ingest = new Ingest(ctx);
  }
  /**
   * Resolve (lazily) the AI adapter: an injected one for tests, otherwise the
   * provider configured in settings. The cached value is dropped whenever
   * settings change (see Settings.updateSettings), so the next call picks up
   * the new provider/config.
   */
  async adapter() {
    if (!this._adapter) this._adapter = await getAdapter(this.settings.provider, this.settings);
    return this._adapter;
  }
  close() { this.db.close(); }

  // ---- Settings: delegated to the Settings controller (issue #8) ----
  getSettings() { return this.settingsCtl.getSettings(); }
  updateSettings(patch) { return this.settingsCtl.updateSettings(patch); }
  setHiddenFolders(list) { return this.settingsCtl.setHiddenFolders(list); }
  setRevealedFolders(list) { return this.settingsCtl.setRevealedFolders(list); }
  listHiddenCandidates() { return this.settingsCtl.listHiddenCandidates(); }

  // ---- Groups: delegated to the Groups controller (issue #8) ----
  groupsConfig() { return this.groups.groupsConfig(); }
  getGroups() { return this.groups.getGroups(); }
  saveGroups(content) { return this.groups.saveGroups(content); }
  saveGroupsConfig(structured) { return this.groups.saveGroupsConfig(structured); }
  linkViolations() { return this.groups.linkViolations(); }
  noteGroup(relPath, config = this.groupsConfig()) { return this.groups.noteGroup(relPath, config); }
  linkNotes(sourceRel, targetRel) { return this.groups.linkNotes(sourceRel, targetRel); }
  // ---------------------------------------------------------------- sync

  /**
   * Reconcile the SQLite index against the vault's actual .md files
   * (files on disk are the source of truth — plan Section 7 "metadata
   * drift"), then apply the user's linkmap.md rules (deterministic
   * word -> note inline links, no AI — see #applyLinkmap). If the linkmap
   * changed any file, reconcile once more so the new edges are indexed.
   */
  sync() {
    // Issue #7: the reconcile loop lives in Indexer; Engine just delegates.
    return this.indexer.sync();
  }


  /**
   * Compute/store embeddings for any active note whose content changed since
   * its last embedding (Phase 2 linker upgrade). Skipped/incremental by
   * design — sync() itself stays synchronous and cheap; only the async
   * operations that actually need semantic scoring (addNote, editNote) pay
   * the embedding cost, and only for notes that changed.
   */
  async ensureEmbeddings() {
    const rows = this.db.prepare("SELECT id, path, content_hash FROM notes WHERE status = 'active'").all();
    let updated = 0;
    for (const row of rows) {
      let raw;
      try {
        raw = readFileRaw(this.vaultPath, row.path);
      } catch {
        continue; // vanished/unreadable since sync — next sync will reconcile
      }
      const hash = crypto.createHash("sha1").update(raw).digest("hex");
      if (row.content_hash === hash) continue;
      const vector = await embed(raw);
      // Embeddings stack not available in this build (packaged sidecar
      // without the transformers module beside it) — leave content_hash
      // untouched so vectors get computed if it appears later.
      if (!vector) return { updated, total: rows.length, unavailable: true };
      this.db
        .prepare("UPDATE notes SET embedding = ?, content_hash = ? WHERE id = ?")
        .run(packVector(vector), hash, row.id);
      updated++;
    }
    return { updated, total: rows.length };
  }

  // Issue #7: listNotes() is owned by the Indexer; Engine delegates to it.
  listNotes() {
    return this.indexer.listNotes();
  }

  // ---- Ingest: delegated to the Ingest controller (issue #8) ----
  addNote(description) { return this.ingest.addNote(description); }
  ingestFile(sourcePath) { return this.ingest.ingestFile(sourcePath); }
  ingestPath(sourcePath, opts) { return this.ingest.ingestPath(sourcePath, opts); }
  // ---- Approval queue: delegated to the ApprovalQueue controller (issue #8) ----
  listApprovals(status = "pending") { return this.approvals.listApprovals(status); }
  getApproval(id) { return this.approvals.getApproval(id); }
  approve(id) { return this.approvals.approve(id); }
  updateApproval(id, content) { return this.approvals.updateApproval(id, content); }
  discard(id) { return this.approvals.discard(id); }
  approveMany(ids) { return this.approvals.approveMany(ids); }
  discardMany(ids) { return this.approvals.discardMany(ids); }
  // ---- Folder indexes: delegated to the FolderIndexer controller (issue #8) ----
  generateFolderIndexes() { return this.folders.generateFolderIndexes(); }
  // ---------------------------------------------------------------- edit (immediate)

  /**
   * Small-edit path (plan Section 4.3): modifies an existing file directly,
   * no approval queue — only new files require approval.
   *
   * AI-restricted notes (private/hidden group traits): editing sends the
   * note's full content to the AI provider, so it needs the user's explicit
   * per-call consent — callers pass allowPrivate after asking. The thrown
   * error carries code AI_CONSENT_REQUIRED so interfaces can offer that.
   */
  async editNote(relPath, instruction, { allowPrivate = false } = {}) {
    this.sync();
    const abs = path.join(this.vaultPath, relPath);
    if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath}`);

    const cfg = this.groupsConfig();
    const group = this.noteGroup(relPath, cfg);
    if (isAiRestricted(cfg, group) && !allowPrivate) {
      const err = new Error(`"${relPath}" is in the ${group} group — sending it to the AI needs your approval`);
      err.code = "AI_CONSENT_REQUIRED";
      err.group = group;
      throw err;
    }

    const before = readFileRaw(this.vaultPath, relPath);
    const ai = await this.adapter();
    const { content: raw } = await ai.generate(editNotePrompt({ path: relPath, content: before, instruction }));
    const after = stripFences(raw);
    if (!after.trim()) throw new Error("Adapter returned empty content; edit aborted, file untouched");
    if (after.trim() === before.trim()) return { path: relPath, before, after: before, changed: false };

    writeNoteFile(this.vaultPath, relPath, after);
    this.sync(); // re-index the changed title/tags/links immediately
    await this.ensureEmbeddings(); // keep this note's semantic vector current
    return { path: relPath, before, after, changed: true };
  }

  /**
   * Manual save from the interface's raw editor. Same two-tier rule as
   * editNote (plan Section 4.3): existing files only — this must never
   * become a backdoor for creating new files without approval.
   */
  saveNote(relPath, content) {
    const abs = path.join(this.vaultPath, relPath);
    if (!abs.startsWith(this.vaultPath)) throw new Error(`Path escapes the vault: ${relPath}`);
    if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath} (new files must go through the approval queue)`);
    if (!content || !content.trim()) throw new Error("Refusing to save empty content; delete the file manually if that's intended");
    const before = readFileRaw(this.vaultPath, relPath);
    if (content.trim() === before.trim()) return { path: relPath, changed: false };
    writeNoteFile(this.vaultPath, relPath, content);
    this.sync();
    return { path: relPath, changed: true };
  }

  /**
   * Replace the tag list of an EXISTING note. An edit to existing content,
   * so it applies immediately — no queue (plan §4.3). Only the `tags:` entry
   * of the frontmatter is rewritten; the rest of the block is preserved
   * verbatim (re-serializing via gray-matter mangles unquoted dates — see
   * autolinkNote).
   */
  setTags(relPath, tags) {
    const abs = path.join(this.vaultPath, relPath);
    if (!abs.startsWith(this.vaultPath)) throw new Error(`Path escapes the vault: ${relPath}`);
    if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath}`);

    const clean = normalizeTags(tags);
    // Bracketed inline YAML list — `tags: ["x", "y"]` — so the value parses
    // back as an array (the original setTags behaviour). An unbracketed
    // `tags: "x", "y"` would parse as a single string and break parseNote.
    const tagsValue = `[${clean.map((t) => JSON.stringify(t)).join(", ")}]`;
    const { changed } = setFrontmatterField(this.vaultPath, relPath, "tags", tagsValue);
    if (changed) this.sync(); // pick the new tags up into the index
    return { path: relPath, tags: clean, changed };
  }

  /**
   * Set (or clear) the link group of an EXISTING note. Like setTags, only the
   * `group:` frontmatter entry is rewritten — the rest of the block is kept
   * verbatim. An empty/null group removes the entry, so the note falls back
   * to its folder default from groups.md (else public).
   */
  // ---- Groups: delegated to the Groups controller (issue #8) ----
  setGroup(relPath, group) { return this.groups.setGroup(relPath, group); }
  setFolderGroup(folder, group, opts) { return this.groups.setFolderGroup(folder, group, opts); }

  /**
   * Wikipedia-style inline linking for an EXISTING note: first mention of
   * any known note's title/name in the body becomes an inline [[link|term]].
   * An edit to an existing file, so it applies immediately (plan §4.3).
   */
  autolinkNote(relPath) {
    this.sync();
    const abs = path.join(this.vaultPath, relPath);
    if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath}`);

    const raw = readFileRaw(this.vaultPath, relPath);
    // Preserve the original frontmatter block verbatim — re-serializing via
    // gray-matter mangles things like unquoted dates.
    const { frontmatter, body } = splitFrontmatter(raw);

    const notes = this.listNotes();
    const allPaths = notes.map((n) => n.path);
    // Wikipedia rule: a target the body already links to isn't linked again.
    const skipTargets = new Set(
      extractWikilinks(body).map((t) => resolveWikilink(t, allPaths)).filter(Boolean)
    );
    // Link-group rules: only offer targets this note's group may link to.
    const cfg = this.groupsConfig();
    const sourceGroup = this.noteGroup(relPath, cfg);
    const terms = filterLinkableTerms(
      buildLinkTerms(notes, { excludePaths: [MASTER_INDEX] }),
      sourceGroup,
      buildPathGroupMap(notes),
      cfg
    );
    const { body: linkedBody, linked } = inlineLinkBody(body, terms, { selfPath: relPath, skipTargets });

    if (!linked.length) return { path: relPath, linked: [], changed: false };
    writeNoteFile(this.vaultPath, relPath, frontmatter + linkedBody);
    this.sync(); // pick the new inline links up as graph edges
    return { path: relPath, linked, changed: true };
  }

  // ---------------------------------------------------------------- search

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
  search(query, { hidden = true } = {}) {
    this.sync();
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hideGroups = hidden
      ? null
      : new Set(
          [...this.groupsConfig().groups.entries()]
            .filter(([, traits]) => traits.has("hidden"))
            .map(([name]) => name)
        );
    const hideFolders = hidden ? [] : (this.settings.hiddenFolders ?? []);
    const isHidden = (r) =>
      (hideGroups && hideGroups.has(r.group ?? "public")) ||
      hideFolders.some((f) => f && (r.path === f || r.path.startsWith(f + "/")));
    const results = [];
    for (const note of this.listNotes()) {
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
      if (score > 0) results.push({ path: note.path, title: note.title, tags: note.tags, group: note.group, score, matches });
    }
    return results.sort((a, b) => b.score - a.score);
  }

  // ---------------------------------------------------------------- graph & chat

  /** Everything the interface's graph view needs, in one call. */
  getGraph() {
    this.sync();
    const notes = this.listNotes();
    const links = this.db
      .prepare(
        `SELECT s.path AS source, t.path AS target
           FROM links l
           JOIN notes s ON s.id = l.source_note_id
           JOIN notes t ON t.id = l.target_note_id`
      )
      .all();
    const pending = this.listApprovals("pending");
    const revealed = new Set(this.settings.revealedFolders ?? []);
    return {
      notes,
      links,
      pending,
      groups: serializeGroups(this.groupsConfig()),
      counts: { notes: notes.length, links: links.length, pending: pending.length },
      folders: listAllFolders(this.vaultPath, { revealed }).filter((f) => f !== ""),
      hiddenFolders: this.settings.hiddenFolders ?? [],
      revealedFolders: this.settings.revealedFolders ?? [],
    };
  }

  /**
   * Natural-language entry point for the chat panel. Routes to the SAME
   * addNote/editNote used by the CLI — the router only classifies intent.
   */
  async chat(message) {
    this.sync();
    const ai = await this.adapter();
    // The router needs paths to route "edit X" requests, but ai-restricted
    // notes don't reveal their titles/tags — only the path the user could
    // have typed themselves.
    const cfg = this.groupsConfig();
    const existingNotes = this.listNotes().map((n) =>
      isAiRestricted(cfg, n.group) ? { ...n, title: "(private)", tags: [] } : n
    );
    const { content: raw } = await ai.generate(chatIntentPrompt({ message, existingNotes }));

    let intent;
    try {
      intent = JSON.parse(stripFences(raw));
    } catch {
      return { type: "reply", reply: stripFences(raw) };
    }

    if (intent.action === "add" && intent.description) {
      const item = await this.addNote(intent.description);
      return { type: "queued", item };
    }
    if (intent.action === "edit" && intent.path && intent.instruction) {
      try {
        const result = await this.editNote(intent.path, intent.instruction);
        return { type: "edited", ...result };
      } catch (err) {
        if (err.code !== "AI_CONSENT_REQUIRED") throw err;
        // Hand the decision back to the interface: it asks the user, then
        // retries via editNote with allowPrivate.
        return { type: "consent", path: intent.path, instruction: intent.instruction, group: err.group };
      }
    }
    return { type: "reply", reply: intent.reply ?? "I couldn't classify that request — try rephrasing." };
  }
}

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
