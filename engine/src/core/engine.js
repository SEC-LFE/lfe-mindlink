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
import { EventEmitter } from "node:events";
import { openDb } from "../../db/index.js";
import { getAdapter } from "../ai/index.js";
import { Indexer } from "./indexer.js";
import { ApprovalQueue } from "./approvalQueue.js";
import { Groups } from "./groupsController.js";
import { Settings } from "./settingsController.js";
import { Ingest } from "./ingest.js";
import { FolderIndexer } from "./folderIndexer.js";
import { NoteEdit } from "./noteEdit.js";
import { Query } from "./query.js";
import { embed, packVector } from "./embeddings.js";
import { draftNotePrompt, chatIntentPrompt, ingestNotePrompt } from "./prompts.js";
import { stripFences } from "./util.js";
import { loadSettings } from "./settings.js";
import { isAiRestricted } from "./groups.js";
import { readFileRaw } from "./vault/noteIO.js";
import { Reset } from "./reset.js";
import { Watcher } from "./watcher.js";
import { Lifecycle } from "./lifecycle.js";
import { Tasks } from "./tasks.js";
import { Templates } from "./templates.js";
import { Versions } from "./versions.js";
import { Assets } from "./assets.js";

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
    const emitter = new EventEmitter();
    const ctx = {
      get vaultPath() { return engine.vaultPath; },
      get db() { return engine.db; },
      get settings() { return engine.settings; },
      set settings(v) { engine.settings = v; },
      get engine() { return engine; },
      get approvals() { return engine.approvals; },
      get templates() { return engine.templates; },
      get versions() { return engine.versions; },
      adapter: () => engine.adapter(),
      ensureEmbeddings: () => engine.ensureEmbeddings(),
      groupsConfig: () => engine.groupsConfig(),
      indexer: this.indexer,
      sync: () => engine.sync(),
      // ADR 001: controllers resolve a note's group and drop the cached
      // adapter through the facade, never via ctx.engine internals.
      noteGroup: (relPath) => engine.noteGroup(relPath),
      invalidateAdapter: () => { engine._adapter = null; },
      // Q1 (research memo): a single in-process event surface so listeners
      // (future live UI push, undo stack, reactive indexer) react to mutations
      // instead of polling. The HTTP bridge currently polls; this is the seam
      // it will subscribe to when a push channel is added.
      on: (event, fn) => emitter.on(event, fn),
      off: (event, fn) => emitter.off(event, fn),
      emit: (event, payload) => emitter.emit(event, payload),
    };
    this.groups = new Groups(ctx);
    this.approvals = new ApprovalQueue(ctx);
    this.settingsCtl = new Settings(ctx);
    this.folders = new FolderIndexer(ctx);
    this.ingest = new Ingest(ctx);
    this.query = new Query(ctx);
    this.reset = new Reset(ctx);
    this.lifecycle = new Lifecycle(ctx);
    this.tasks = new Tasks(ctx);
    this.notes = new NoteEdit(ctx);
    this.templates = new Templates(ctx);
    this.versions = new Versions(ctx);
    this.assets = new Assets(ctx);
    // Issue #18 / #27: expose the in-process event bus on the Engine itself
    // (the ctx facade already wires on/off/emit to this same emitter) so the
    // HTTP bridge can subscribe to note-changed / approvals for SSE push.
    this._emitter = emitter;
    // Issue #36: filesystem watcher. Not started by default — call
    // startWatcher() to enable (serve starts it; one-shot commands don't).
    this._watcher = new Watcher(this.vaultPath, () => this.sync());
  }
  // ---- Event bus (issue #18 / #27): subscribe to note-changed / approvals ----
  on(event, fn) { return this._emitter.on(event, fn); }
  off(event, fn) { return this._emitter.off(event, fn); }
  emit(event, payload) { return this._emitter.emit(event, payload); }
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
  close() {
    this.stopWatcher();
    this.db.close();
  }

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
    // Issue #18 / #22: only embed notes whose file content moved since the
    // last embed. sync() populates content_hash from the file; we compare it
    // to embedded_hash and skip the readFileRaw+hash+embed entirely for the
    // unchanged majority, so a large vault doesn't get re-read on every call.
    const rows = this.db
      .prepare("SELECT id, path, content_hash, embedded_hash FROM notes WHERE status = 'active'")
      .all();
    let updated = 0;
    for (const row of rows) {
      if (row.content_hash && row.content_hash === row.embedded_hash) continue; // unchanged
      let raw;
      try {
        raw = readFileRaw(this.vaultPath, row.path);
      } catch {
        continue; // vanished/unreadable since sync — next sync will reconcile
      }
      const hash = crypto.createHash("sha1").update(raw).digest("hex");
      if (row.content_hash && row.content_hash !== hash) {
        // Disk moved again since the last sync; refresh the stored hash so the
        // next sync's incremental reconcile stays authoritative.
        this.db.prepare("UPDATE notes SET content_hash = ? WHERE id = ?").run(hash, row.id);
      }
      const vector = await embed(raw);
      // Embeddings stack not available in this build (packaged sidecar
      // without the transformers module beside it) — leave hashes
      // untouched so vectors get computed if it appears later.
      if (!vector) return { updated, total: rows.length, unavailable: true };
      this.db
        .prepare("UPDATE notes SET embedding = ?, content_hash = ?, embedded_hash = ? WHERE id = ?")
        .run(packVector(vector), hash, hash, row.id);
      updated++;
    }
    return { updated, total: rows.length };
  }

  // Issue #7: listNotes() is owned by the Indexer; Engine delegates to it.
  listNotes(opts) {
    return this.indexer.listNotes(opts);
  }

  // ---- Ingest: delegated to the Ingest controller (issue #8) ----
  addNote(description, opts) { return this.ingest.addNote(description, opts); }
  createNotebook(topic) { return this.ingest.createNotebook(topic); }
  ingestFile(sourcePath) { return this.ingest.ingestFile(sourcePath); }
  ingestPath(sourcePath, opts) { return this.ingest.ingestPath(sourcePath, opts); }
  // ---- Templates: delegated to the Templates controller (issue #47) ----
  listTemplates() { return this.templates.listTemplates(); }
  getTemplate(name) { return this.templates.getTemplate(name); }
  createTemplate(name, content) { return this.templates.createTemplate(name, content); }
  deleteTemplate(name) { return this.templates.deleteTemplate(name); }
  // ---- Version history: delegated to the Versions controller (issue #57) ----
  getNoteVersions(path, opts) { return this.versions.listVersions(path, opts); }
  getNoteVersion(id) { return this.versions.getVersion(id); }
  restoreNoteVersion(id) { return this.versions.restoreVersion(id); }

  // ---- Attachments: delegated to the Assets controller (issue #53) ----
  saveAsset(notePath, filename, buf) { return this.assets.saveAsset(notePath, filename, buf); }
  listAssets(notePath) { return this.assets.listAssets(notePath); }
  resolveAsset(relPath) { return this.assets.resolveAsset(relPath); }
  // ---- Approval queue: delegated to the ApprovalQueue controller (issue #8) ----
  listApprovals(status = "pending") { return this.approvals.listApprovals(status); }
  getApproval(id) { return this.approvals.getApproval(id); }
  approve(id) { return this.approvals.approve(id); }
  updateApproval(id, content) { return this.approvals.updateApproval(id, content); }
  discard(id) { return this.approvals.discard(id); }
  approveMany(ids) { return this.approvals.approveMany(ids); }
  discardMany(ids) { return this.approvals.discardMany(ids); }

  // ---- Tasks: delegated to the Tasks controller (issue #49) ----
  scanTasks(opts) { return this.tasks.scanTasks(opts); }
  toggleTask(notePath, lineNumber) { return this.tasks.toggleTask(notePath, lineNumber); }

  // ---- Reset: delegated to the Reset controller ----
  listResetCandidates() { return this.reset.listCandidates(); }
  resetGenerated(relPaths) { return this.reset.resetGenerated(relPaths); }
  wipeNotes(relPaths) { return this.reset.wipeNotes(relPaths); }
  wipeEntireVault() { return this.reset.wipeEntireVault(); }
  // ---- Folder indexes: delegated to the FolderIndexer controller (issue #8) ----
  generateFolderIndexes() { return this.folders.generateFolderIndexes(); }
  // ---- Lifecycle: delegated to the Lifecycle controller (issue #58) ----
  setNoteStatus(path, status) { return this.lifecycle.setNoteStatus(path, status); }
  listTrash() { return this.lifecycle.listTrash(); }
  emptyTrash() { return this.lifecycle.emptyTrash(); }

  // ---- Watcher: delegated to the Watcher controller (issue #36) ----
  startWatcher() { this._watcher.start(); }
  stopWatcher() { this._watcher.stop(); }
  pinNote(path, pinned) { return this.lifecycle.pinNote(path, pinned); }
  setNoteColor(path, color) { return this.lifecycle.setNoteColor(path, color); }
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
    return this.notes.editNote(relPath, instruction, { allowPrivate });
  }

  saveNote(relPath, content) { return this.notes.saveNote(relPath, content); }

  setTags(relPath, tags) { return this.notes.setTags(relPath, tags); }

  // ---- Groups: delegated to the Groups controller (issue #8) ----
  setGroup(relPath, group) { return this.groups.setGroup(relPath, group); }
  setFolderGroup(folder, group, opts) { return this.groups.setFolderGroup(folder, group, opts); }

  autolinkNote(relPath) { return this.notes.autolinkNote(relPath); }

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
  search(query, opts) { return this.query.search(query, opts); }

  // ---------------------------------------------------------------- graph & chat

  /** Everything the interface's graph view needs, in one call. */
  getGraph(opts) { return this.query.getGraph(opts); }

  /** Unlinked mentions from the query layer: existing note bodies that
   *  contain [[wikilinks]] without a corresponding indexed edge. */
  unlinkedMentions() {
    return this.query.unlinkedMentions();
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

    if (intent.action === "add" && intent.notebook) {
      const notebook = await this.createNotebook(intent.notebook);
      return { type: "notebook", notebook };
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
