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
import matter from "gray-matter";
import { openDb } from "../../db/index.js";
import { getAdapter } from "../ai/index.js";
import { proposeLinks, inlineLinkBody, buildLinkTerms, parseLinkmap } from "./linker.js";
import { embed, packVector } from "./embeddings.js";
import { draftNotePrompt, editNotePrompt, chatIntentPrompt, ingestNotePrompt } from "./prompts.js";
import { loadSettings, saveSettings, SETTING_KEYS, PROVIDERS } from "./settings.js";
import {
  GROUPS_FILE,
  DEFAULT_GROUP,
  parseGroups,
  resolveGroup,
  canLink,
  isHiddenGroup,
  isAiRestricted,
  serializeGroups,
  groupsTemplate,
  buildGroupsMarkdown,
} from "./groups.js";
import {
  listMarkdownFiles,
  listFolders,
  listAllFolders,
  listFolderEntries,
  scanHiddenCandidates,
  parseNote,
  normalizeTags,
  extractWikilinks,
  resolveWikilink,
  slugify,
  readFileRaw,
  writeNoteFile,
  pathToWikilink,
  isWikilinkable,
  SKIP_DIRS,
} from "./vault.js";

const MASTER_INDEX = "Index/index.md";
const LINKMAP_FILE = "linkmap.md";
const INGESTIBLE_EXTS = new Set([".md", ".txt", ".pdf", ".docx"]);
// PDFs can be book-sized; cap what goes into the summarize prompt so one
// giant file can't blow the model's context (the note is a summary anyway).
const MAX_INGEST_CHARS = 15000;
// Frontmatter marker on generated per-folder indexes. Only files carrying it
// are ever rewritten by regeneration — a hand-written index.md is never touched.
// The legacy "vaultmind-" marker (pre-rename) is still recognized as ours so
// existing generated indexes keep being owned; new writes use the new marker.
const FOLDER_INDEX_GENERATOR = "mindlink-folder-index";
const FOLDER_INDEX_GENERATORS = new Set([FOLDER_INDEX_GENERATOR, "vaultmind-folder-index"]);

function now() {
  return new Date().toISOString();
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

/** Models sometimes wrap output in ``` fences despite instructions; strip them. */
function stripFences(text) {
  const t = text.trim();
  const m = t.match(/^```(?:markdown|md|json)?\n([\s\S]*?)\n```$/);
  return m ? m[1] : t;
}

export class Engine {
  /**
   * @param {string} vaultPath
   * @param {{adapter?: import("../ai/adapter.js").AIAdapter}} [opts] - inject an
   *   adapter for tests; otherwise resolved from config via getAdapter().
   */
  constructor(vaultPath, { adapter } = {}) {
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
  }

  async adapter() {
    if (!this._adapter) this._adapter = await getAdapter(this.settings.provider, this.settings);
    return this._adapter;
  }

  // ---------------------------------------------------------------- settings

  getSettings() {
    return { ...this.settings };
  }

  /**
   * Update per-vault settings (provider, ollamaHost, ollamaModel,
   * claudeModel). Persisted to <vault>/.mindlink/settings.json and applied
   * immediately — the cached adapter is dropped so the next AI call uses the
   * new provider. Secrets (ANTHROPIC_API_KEY) stay in .env, never here.
   */
  updateSettings(patch) {
    const clean = {};
    for (const key of SETTING_KEYS) {
      const value = patch[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || !value.trim()) throw new Error(`Setting "${key}" must be a non-empty string`);
      clean[key] = value.trim();
    }
    if (clean.provider && !PROVIDERS.includes(clean.provider.toLowerCase())) {
      throw new Error(`Unknown provider "${clean.provider}" (expected ${PROVIDERS.join(", ")})`);
    }
    if (clean.provider) clean.provider = clean.provider.toLowerCase();
    if (!Object.keys(clean).length) throw new Error(`Nothing to update (settable keys: ${SETTING_KEYS.join(", ")})`);

    this.settings = { ...this.settings, ...clean };
    saveSettings(this.vaultPath, this.settings);
    this._adapter = null; // next AI call picks up the new provider/config
    return this.getSettings();
  }

  close() {
    this.db.close();
  }

  // ---------------------------------------------------------------- folders

  /**
   * Folders hidden vault-wide (shared via .mindlink/settings.json — travels
   * with the vault, unlike the interface's local-only additions).
   */
  setHiddenFolders(list) {
    this.settings.hiddenFolders = Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
    saveSettings(this.vaultPath, this.settings);
    return this.settings.hiddenFolders;
  }

  /**
   * Dot-folders explicitly un-hidden via "reveal system folders" — once
   * revealed, their notes are indexed like any other folder (recursive:
   * revealing a folder reveals its whole subtree, see vault.js isRevealed).
   */
  setRevealedFolders(list) {
    this.settings.revealedFolders = Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
    saveSettings(this.vaultPath, this.settings);
    this.sync(); // pick newly-revealed folders' notes up into the index immediately
    return this.settings.revealedFolders;
  }

  /**
   * Explicit, opt-in scan for folders normally invisible to the vault walk
   * (dot-folders, plus real Windows-hidden folders) — candidates the user
   * can choose to reveal. Never run implicitly; the interface calls this
   * only when the user opens the "reveal system folders" picker.
   */
  listHiddenCandidates() {
    return scanHiddenCandidates(this.vaultPath);
  }

  // ---------------------------------------------------------------- link groups

  /**
   * Parsed groups.md (built-in public/private/hidden defaults when the file
   * doesn't exist). Files are the source of truth, so this re-reads on every
   * call — trivial at personal-vault scale.
   */
  groupsConfig() {
    let raw = "";
    try {
      raw = fs.readFileSync(path.join(this.vaultPath, GROUPS_FILE), "utf-8");
    } catch {}
    return parseGroups(raw);
  }

  /** Config for the interface: raw file (template when missing) + parsed view. */
  getGroups() {
    const abs = path.join(this.vaultPath, GROUPS_FILE);
    const exists = fs.existsSync(abs);
    const raw = exists ? fs.readFileSync(abs, "utf-8") : groupsTemplate();
    return { file: GROUPS_FILE, exists, raw, ...serializeGroups(parseGroups(raw)) };
  }

  /**
   * Write groups.md (created on first save — it's vault config, not a note,
   * so it doesn't go through the approval queue, same as linkmap.md), then
   * sync so every note's group is re-resolved under the new rules.
   */
  saveGroups(content) {
    if (typeof content !== "string" || !content.trim()) throw new Error("groups.md content must be a non-empty string");
    fs.writeFileSync(
      path.join(this.vaultPath, GROUPS_FILE),
      content.endsWith("\n") ? content : content + "\n",
      "utf-8"
    );
    this.sync();
    return this.getGroups();
  }

  /**
   * Write groups.md from the structured form the interface's visual editor
   * sends ({groups, folderDefaults, rules} — same shape getGroups returns).
   * The file stays the source of truth; this just serializes the form to it.
   */
  saveGroupsConfig(structured) {
    return this.saveGroups(buildGroupsMarkdown(structured));
  }

  /**
   * Existing links (as indexed from the actual files) that the CURRENT rules
   * would forbid creating — e.g. a note linked while public, later moved to
   * a private group. Report-only: rules gate creation, they never strip
   * links from files, so cleaning these up is the user's call.
   */
  linkViolations() {
    this.sync(); // report against what's really in the files right now
    const cfg = this.groupsConfig();
    return this.db
      .prepare(
        `SELECT s.path AS source, COALESCE(s.grp, 'public') AS sourceGroup,
                t.path AS target, COALESCE(t.grp, 'public') AS targetGroup
           FROM links l
           JOIN notes s ON s.id = l.source_note_id
           JOIN notes t ON t.id = l.target_note_id
          WHERE s.path NOT IN (?, ?)
          ORDER BY s.path, t.path`
      )
      // linkmap.md/groups.md are config, not content — a rule that NAMES a
      // private target isn't a leak-carrying link. The master index is NOT
      // exempt: a listing there is a real link worth surfacing.
      .all(LINKMAP_FILE, GROUPS_FILE)
      .filter((r) => !canLink(cfg, r.sourceGroup, r.targetGroup));
  }

  /** A note's group, straight from its file + groups.md (index not needed). */
  noteGroup(relPath, config = this.groupsConfig()) {
    let fmGroup = null;
    try {
      ({ fmGroup } = parseNote(this.vaultPath, relPath));
    } catch {}
    return resolveGroup(config, relPath, fmGroup);
  }

  // ---------------------------------------------------------------- sync

  /**
   * Reconcile the SQLite index against the vault's actual .md files
   * (files on disk are the source of truth — plan Section 7 "metadata
   * drift"), then apply the user's linkmap.md rules (deterministic
   * word -> note inline links, no AI — see #applyLinkmap). If the linkmap
   * changed any file, reconcile once more so the new edges are indexed.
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
        this.#setTags(noteId, note.tags);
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
            insertLink.run(idByPath.get(note.path), idByPath.get(targetPath), now());
            links++;
          }
        }
      }
      return { notes: parsed.length, links, removed };
    })();
    return result;
  }

  /**
   * Apply the user's linkmap (linkmap.md at the vault root): each rule maps
   * a word to a note; the FIRST mention of that word in any note becomes an
   * inline [[link|word]] — unless the note already links that target, which
   * is also what makes this idempotent (steady state = zero writes, so the
   * interface's periodic sync doesn't churn files). Fully deterministic:
   * no AI adapter is ever touched.
   */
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
    const groupByPath = new Map(notes.map((n) => [n.path, n.group]));

    let changed = 0;
    for (const note of notes) {
      if (note.path === LINKMAP_FILE || note.path === MASTER_INDEX || note.path === GROUPS_FILE) continue;
      let raw;
      try {
        raw = readFileRaw(this.vaultPath, note.path);
      } catch {
        continue;
      }
      const allowedTerms = terms.filter((t) =>
        canLink(cfg, note.group, groupByPath.get(t.path) ?? DEFAULT_GROUP)
      );
      if (!allowedTerms.length) continue;
      const fmMatch = raw.match(/^---\n[\s\S]*?\n---\n?/);
      const fmBlock = fmMatch ? fmMatch[0] : "";
      const body = raw.slice(fmBlock.length);
      const skipTargets = new Set(
        extractWikilinks(body).map((t) => resolveWikilink(t, allPaths)).filter(Boolean)
      );
      const { body: linkedBody, linked } = inlineLinkBody(body, allowedTerms, { selfPath: note.path, skipTargets });
      if (linked.length) {
        writeNoteFile(this.vaultPath, note.path, fmBlock + linkedBody);
        changed++;
      }
    }
    return { changed, entries: entries.length };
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

  #setTags(noteId, tags) {
    this.db.prepare("DELETE FROM note_tags WHERE note_id = ?").run(noteId);
    for (const tag of tags) {
      this.db.prepare("INSERT OR IGNORE INTO tags (name) VALUES (?)").run(tag);
      const { id } = this.db.prepare("SELECT id FROM tags WHERE name = ?").get(tag);
      this.db.prepare("INSERT OR IGNORE INTO note_tags (note_id, tag_id) VALUES (?, ?)").run(noteId, id);
    }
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

  // ---------------------------------------------------------------- add (queued)

  /**
   * Notes whose metadata (path/title/tags) may appear in AI prompt context.
   * ai-restricted groups (private/hidden traits) never show up passively —
   * only editNote with explicit consent ever sends their content anywhere.
   * Notes under a vault-level hidden folder get the same treatment: hiding
   * a folder is "as hidden as" the hidden-trait groups (only vault-level
   * hides are enforceable server-side; the interface's local-only hides are
   * a display-only concern, see /api/folders/hidden).
   */
  #aiVisibleNotes(cfg = this.groupsConfig()) {
    const hidden = this.settings.hiddenFolders ?? [];
    const underHiddenFolder = (p) => hidden.some((f) => p === f || p.startsWith(`${f}/`));
    return this.listNotes().filter((n) => !isAiRestricted(cfg, n.group) && !underHiddenFolder(n.path));
  }

  /**
   * Core loop step 1-3 (plan Section 4.2): draft via adapter, propose links,
   * queue for approval. Never writes the file — that happens in approve().
   */
  async addNote(description) {
    this.sync(); // reconcile-on-read so the linker sees current reality
    await this.ensureEmbeddings();
    const ai = await this.adapter();
    const folders = listFolders(this.vaultPath);
    const existingNotes = this.#aiVisibleNotes();

    const { content: raw } = await ai.generate(
      draftNotePrompt({ description, folders, existingNotes, today: today() })
    );
    return this.#queueDraft(raw, { folders, reason: description });
  }

  /**
   * Shared by addNote() and ingestFile(): parse the AI's raw markdown output,
   * pick a path, propose links, and queue the draft for approval. Never
   * writes to disk (plan Section 4.3) — that happens only in approve().
   */
  async #queueDraft(rawMarkdown, { folders, reason, extraFrontmatter = {} }) {
    const md = stripFences(rawMarkdown);
    const { data, content: body } = matter(md);
    const title = typeof data.title === "string" && data.title.trim() ? data.title.trim() : "Untitled";
    const tags = normalizeTags(data.tags);
    const folder = folders.includes(data.folder) ? data.folder : (folders.includes("Concepts") ? "Concepts" : folders[0] ?? "");

    let relPath = path.posix.join(folder, `${slugify(title)}.md`);
    relPath = this.#dedupePath(relPath);

    // Re-serialize without the transport-only `folder` key so the written
    // file carries clean Obsidian frontmatter.
    const content = matter.stringify(body.replace(/^\n+/, ""), {
      title,
      tags,
      created: typeof data.created === "string" ? data.created : today(),
      ...extraFrontmatter,
    });

    // Link-group rules: the draft's group (its folder default, or an explicit
    // frontmatter group the adapter carried through) constrains proposals.
    const cfg = this.groupsConfig();
    const draftGroup = resolveGroup(cfg, relPath, typeof data.group === "string" ? data.group : null);

    const draftVector = await embed(`${title}\n${body}`);
    const links = proposeLinks(this.db, { title, tags, content: body, embedding: draftVector }, {
      allowTarget: (note) => canLink(cfg, draftGroup, note.grp ?? DEFAULT_GROUP),
    });

    const id = this.db
      .prepare(
        `INSERT INTO approval_queue
           (proposed_path, proposed_title, proposed_content, proposed_tags, proposed_links, reason, created_at, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`
      )
      .run(relPath, title, content, JSON.stringify(tags), JSON.stringify(links.map((l) => l.path)), reason, now())
      .lastInsertRowid;

    return { id: Number(id), path: relPath, title, tags, links, content, reason };
  }

  // ---------------------------------------------------------------- ingest (queued)

  /**
   * Phase 4 (plan Section 5, "later"): run one existing external file through
   * the same drafting/linking pipeline as addNote — extract content,
   * summarize into a proper note, propose links, queue for approval. Scope
   * for now is .txt/.md only; PDFs etc. are a documented fast-follow, not
   * silently expanded to here.
   */
  async ingestFile(sourcePath) {
    const abs = path.resolve(sourcePath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`No such file: ${abs}`);
    }
    const ext = path.extname(abs).toLowerCase();
    if (!INGESTIBLE_EXTS.has(ext)) {
      throw new Error(`Ingestion currently supports .txt, .md and .pdf — got "${ext}" (${abs})`);
    }

    this.sync();
    await this.ensureEmbeddings();
    const ai = await this.adapter();
    const folders = listFolders(this.vaultPath);
    const existingNotes = this.#aiVisibleNotes();
    let rawSource = await this.#extractSource(abs, ext);
    if (rawSource.length > MAX_INGEST_CHARS) {
      rawSource = rawSource.slice(0, MAX_INGEST_CHARS) +
        `\n\n[NOTE: source truncated — only the first ${MAX_INGEST_CHARS} characters are shown; summarize what is here.]`;
    }
    const sourceName = path.basename(abs);

    const { content: raw } = await ai.generate(
      ingestNotePrompt({ sourceName, rawContent: rawSource, folders, existingNotes, today: today() })
    );
    const item = await this.#queueDraft(raw, {
      folders,
      reason: `Ingested from: ${abs}`,
      extraFrontmatter: { source: sourceName },
    });
    return { ...item, source: abs };
  }

  /**
   * Ingest a single file, or every .txt/.md file under a directory (plan
   * Section 5, Phase 4: "batch-review imported drafts rather than
   * one-by-one" — this is the batch side; approveMany()/discardMany() are
   * the review side). One bad file doesn't abort the rest of the batch.
   */
  async ingestPath(sourcePath, { onProgress } = {}) {
    const abs = path.resolve(sourcePath);
    if (!fs.existsSync(abs)) throw new Error(`No such path: ${abs}`);
    const files = fs.statSync(abs).isDirectory() ? this.#walkIngestible(abs) : [abs];

    const queued = [];
    const errors = [];
    for (let i = 0; i < files.length; i++) {
      onProgress?.({ file: files[i], index: i + 1, total: files.length });
      try {
        queued.push(await this.ingestFile(files[i]));
      } catch (err) {
        errors.push({ path: files[i], error: err.message });
      }
    }
    return { queued, errors };
  }

  // ---------------------------------------------------------------- folder indexes

  /**
   * Generate/refresh an index.md in every non-empty folder under the vault,
   * so the whole tree is navigable as linked notes ("the filesystem is the
   * vault"). Deterministic — no AI call, works offline. The two-tier rule
   * applies unchanged:
   *   - folder with no index.md            -> draft queued for approval
   *   - index.md previously generated by us -> rewritten immediately (edit
   *     to an existing file), only if its content actually changed
   *   - index.md written by a human         -> never touched, reported as skipped
   */
  generateFolderIndexes() {
    this.sync();
    const queued = [];
    const updated = [];
    const skipped = [];
    const removed = [];
    const errors = [];

    const folders = listAllFolders(this.vaultPath);
    // Only non-empty folders get an index; empty ones would be pure noise.
    // Folders whose path can't appear in a wikilink ([ ] # | ^ — e.g. a
    // Next.js "[id]" route dir) get NO index: the file could never be linked
    // to, so it would just sit orphaned in the graph.
    const willHaveIndex = new Set();
    const entriesByFolder = new Map();
    for (const rel of folders) {
      const entries = listFolderEntries(this.vaultPath, rel);
      entriesByFolder.set(rel, entries);
      const nonEmpty = entries.dirs.length || entries.mdFiles.length || entries.otherFiles.length;
      if (nonEmpty && isWikilinkable(rel)) willHaveIndex.add(rel);
    }

    const pendingPaths = new Set(
      this.db.prepare("SELECT proposed_path FROM approval_queue WHERE status = 'pending'").all().map((r) => r.proposed_path)
    );

    for (const rel of folders) {
      const indexRel = rel ? `${rel}/index.md` : "index.md";
      if (indexRel === MASTER_INDEX) continue; // the hand-seeded master index stays the master

      // Clean up indexes WE generated in unlinkable folders before this rule
      // existed — they're permanent orphans. Only files carrying our
      // generator marker are ever deleted; hand-written ones are untouched.
      if (!isWikilinkable(rel)) {
        try {
          const abs = path.join(this.vaultPath, indexRel);
          if (fs.existsSync(abs)) {
            const { data } = matter(readFileRaw(this.vaultPath, indexRel));
            if (FOLDER_INDEX_GENERATORS.has(data.generator)) {
              fs.rmSync(abs);
              removed.push(indexRel);
            } else {
              skipped.push(indexRel);
            }
          }
        } catch (err) {
          errors.push({ folder: rel, error: err.message });
        }
        continue;
      }

      if (!willHaveIndex.has(rel)) continue;
      try {
        const abs = path.join(this.vaultPath, indexRel);
        const exists = fs.existsSync(abs);
        let created = today();
        if (exists) {
          const { data } = matter(readFileRaw(this.vaultPath, indexRel));
          if (!FOLDER_INDEX_GENERATORS.has(data.generator)) {
            skipped.push(indexRel); // human-owned file — hands off
            continue;
          }
          if (typeof data.created === "string") created = data.created;
        }

        const content = this.#folderIndexMarkdown(rel, entriesByFolder.get(rel), willHaveIndex, created);

        if (exists) {
          if (content.trim() !== readFileRaw(this.vaultPath, indexRel).trim()) {
            writeNoteFile(this.vaultPath, indexRel, content);
            updated.push(indexRel);
          }
        } else if (!pendingPaths.has(indexRel)) {
          this.db
            .prepare(
              `INSERT INTO approval_queue
                 (proposed_path, proposed_title, proposed_content, proposed_tags, proposed_links, reason, created_at, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`
            )
            .run(indexRel, rel || path.basename(this.vaultPath), content, JSON.stringify(["folder-index"]), "[]",
              `Folder index for ${rel || "the vault root"}`, now());
          pendingPaths.add(indexRel);
          queued.push(indexRel);
        }
      } catch (err) {
        errors.push({ folder: rel, error: err.message });
      }
    }

    if (updated.length || removed.length) this.sync();
    return { folders: willHaveIndex.size, queued, updated, skipped, removed, errors };
  }

  #folderIndexMarkdown(rel, { dirs, mdFiles, otherFiles }, willHaveIndex, created) {
    const name = rel ? rel.split("/").pop() : path.basename(this.vaultPath);
    const lines = [
      "---",
      `title: ${name}`,
      "tags:",
      "  - folder-index",
      `created: '${created}'`,
      `generator: ${FOLDER_INDEX_GENERATOR}`,
      "---",
      "",
      `# ${name}`,
      "",
      `Index of \`${rel || "."}\` — generated by LFE Mindlink; regenerating overwrites this file.`,
    ];
    if (dirs.length) {
      lines.push("", "## Folders");
      for (const d of dirs) {
        const childRel = rel ? `${rel}/${d}` : d;
        // Link to the subfolder's own index when it has (or will get) one.
        lines.push(willHaveIndex.has(childRel) ? `- [[${childRel}/index|${d}/]]` : `- \`${d}/\``);
      }
    }
    const notes = mdFiles.filter((f) => f !== "index.md");
    if (notes.length) {
      lines.push("", "## Notes");
      for (const f of notes) {
        const noteRel = rel ? `${rel}/${f}` : f;
        // Filenames with [ ] # | ^ can't be wikilinked — list them plainly.
        lines.push(isWikilinkable(noteRel) ? `- [[${pathToWikilink(noteRel)}]]` : `- \`${f}\``);
      }
    }
    if (otherFiles.length) {
      lines.push("", "## Files");
      for (const f of otherFiles) lines.push(`- \`${f}\``);
    }
    return lines.join("\n") + "\n";
  }

  /** Pull plain text out of one ingestible file, by extension. */
  async #extractSource(abs, ext) {
    if (ext === ".pdf") {
      // pdf-parse v2 (class API). Dynamically imported so vaults that never
      // touch PDFs don't pay the pdfjs startup cost.
      const { PDFParse } = await import("pdf-parse");
      const parser = new PDFParse({ data: fs.readFileSync(abs) });
      try {
        const { text } = await parser.getText();
        if (!text || !text.trim()) {
          throw new Error("no extractable text — likely a scanned/image-only PDF (OCR isn't supported)");
        }
        return text;
      } finally {
        await parser.destroy().catch(() => {});
      }
    }
    if (ext === ".docx") {
      const mammoth = await import("mammoth");
      const { value } = await (mammoth.default ?? mammoth).extractRawText({ path: abs });
      if (!value || !value.trim()) throw new Error("no extractable text in .docx");
      return value;
    }
    return fs.readFileSync(abs, "utf-8");
  }

  #walkIngestible(dir) {
    const out = [];
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith(".")) walk(path.join(d, entry.name));
        } else if (entry.isFile() && INGESTIBLE_EXTS.has(path.extname(entry.name).toLowerCase())) {
          out.push(path.join(d, entry.name));
        }
      }
    };
    walk(dir);
    return out;
  }

  #dedupePath(relPath) {
    const taken = (p) =>
      fs.existsSync(path.join(this.vaultPath, p)) ||
      this.db.prepare("SELECT 1 FROM approval_queue WHERE proposed_path = ? AND status = 'pending'").get(p);
    if (!taken(relPath)) return relPath;
    const base = relPath.replace(/\.md$/, "");
    for (let i = 2; ; i++) {
      const candidate = `${base}-${i}.md`;
      if (!taken(candidate)) return candidate;
    }
  }

  // ---------------------------------------------------------------- approvals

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
    const notes = this.listNotes();

    // Link-group rules: the new note's group (frontmatter, else its folder's
    // default) decides which targets it may link to at all.
    const cfg = this.groupsConfig();
    const draftGroup = resolveGroup(cfg, row.proposed_path, typeof draftFm.group === "string" ? draftFm.group : null);
    const groupByPath = new Map(notes.map((n) => [n.path, n.group]));
    const allowedTarget = (p) => canLink(cfg, draftGroup, groupByPath.get(p) ?? DEFAULT_GROUP);

    const linkTargets = row.proposed_links.filter(
      (p) => fs.existsSync(path.join(this.vaultPath, p)) && allowedTarget(p)
    );
    const skipTargets = new Set(
      extractWikilinks(draftBody).map((t) => resolveWikilink(t, notes.map((n) => n.path))).filter(Boolean)
    );
    const terms = buildLinkTerms(notes, { excludePaths: [MASTER_INDEX] }).filter((t) => allowedTarget(t.path));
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
      this.#setTags(noteId, row.proposed_tags);

      const idByPath = (p) => this.db.prepare("SELECT id FROM notes WHERE path = ?").get(p)?.id;
      for (const target of linkTargets) {
        const targetId = idByPath(target);
        if (!targetId) continue;
        this.db
          .prepare("INSERT OR IGNORE INTO links (source_note_id, target_note_id, created_at) VALUES (?, ?, ?)")
          .run(noteId, targetId, now());
        // Backlink in both DB and the target file itself (plan Section 4.2
        // step 5) — but only when the target's group may link back.
        if (canLink(cfg, groupByPath.get(target) ?? DEFAULT_GROUP, draftGroup)) {
          this.db
            .prepare("INSERT OR IGNORE INTO links (source_note_id, target_note_id, created_at) VALUES (?, ?, ?)")
            .run(targetId, noteId, now());
          this.#appendBacklink(target, row.proposed_path);
        }
      }
      this.db.prepare("UPDATE approval_queue SET status = 'approved' WHERE id = ?").run(id);
    })();

    // Folder indexes are navigation scaffolding, not content notes — hundreds
    // of them would drown the hand-curated master index.
    const { data: fm } = matter(row.proposed_content);
    if (!FOLDER_INDEX_GENERATORS.has(fm.generator)) this.#addToMasterIndex(row.proposed_path);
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
  #appendBacklink(targetRelPath, newNoteRelPath) {
    const link = `[[${pathToWikilink(newNoteRelPath)}]]`;
    let raw = readFileRaw(this.vaultPath, targetRelPath);
    if (raw.includes(link)) return;
    const lines = raw.trimEnd().split("\n");
    const relatedIdx = lines.findLastIndex((l) => l.startsWith("Related:"));
    if (relatedIdx >= 0) lines[relatedIdx] += `, ${link}`;
    else lines.push("", `Related: ${link}`);
    writeNoteFile(this.vaultPath, targetRelPath, lines.join("\n"));
  }

  /** Add the new note to the master index under a heading matching its folder. */
  #addToMasterIndex(newNoteRelPath) {
    const indexAbs = path.join(this.vaultPath, MASTER_INDEX);
    if (!fs.existsSync(indexAbs) || newNoteRelPath === MASTER_INDEX) return;
    const link = `- [[${pathToWikilink(newNoteRelPath)}]]`;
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
    const raw = readFileRaw(this.vaultPath, relPath);
    const tagsLine = `tags: [${clean.map((t) => JSON.stringify(t)).join(", ")}]`;

    const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n?/);
    let next;
    if (fmMatch) {
      // Matches `tags: <inline>` plus any following block-list `  - x` lines.
      const tagsEntry = /^tags:[^\n]*(?:\n[ \t]+-[^\n]*)*/m;
      const fm = tagsEntry.test(fmMatch[1])
        ? fmMatch[1].replace(tagsEntry, tagsLine)
        : `${fmMatch[1]}\n${tagsLine}`;
      next = `---\n${fm}\n---\n${raw.slice(fmMatch[0].length)}`;
    } else {
      next = `---\n${tagsLine}\n---\n\n${raw.replace(/^\n+/, "")}`;
    }

    if (next === raw) return { path: relPath, tags: clean, changed: false };
    writeNoteFile(this.vaultPath, relPath, next);
    this.sync(); // pick the new tags up into the index
    return { path: relPath, tags: clean, changed: true };
  }

  /**
   * Set (or clear) the link group of an EXISTING note. Like setTags, only the
   * `group:` frontmatter entry is rewritten — the rest of the block is kept
   * verbatim. An empty/null group removes the entry, so the note falls back
   * to its folder default from groups.md (else public).
   */
  setGroup(relPath, group) {
    const abs = path.join(this.vaultPath, relPath);
    if (!abs.startsWith(this.vaultPath)) throw new Error(`Path escapes the vault: ${relPath}`);
    if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath}`);

    const clean = typeof group === "string" ? group.trim().toLowerCase() : "";
    if (clean && !/^[a-z0-9][\w-]*$/.test(clean)) {
      throw new Error(`Invalid group name: ${group} (letters/digits/dashes/underscores, starting with a letter or digit)`);
    }

    const raw = readFileRaw(this.vaultPath, relPath);
    const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n?/);
    let next;
    if (fmMatch) {
      let fm;
      if (clean) {
        fm = /^group:/m.test(fmMatch[1])
          ? fmMatch[1].replace(/^group:[^\n]*$/m, `group: ${clean}`)
          : `${fmMatch[1]}\ngroup: ${clean}`;
      } else {
        fm = fmMatch[1].split("\n").filter((l) => !/^group:/.test(l)).join("\n");
      }
      next = fm.trim()
        ? `---\n${fm}\n---\n${raw.slice(fmMatch[0].length)}`
        : raw.slice(fmMatch[0].length).replace(/^\n+/, "");
    } else if (clean) {
      next = `---\ngroup: ${clean}\n---\n\n${raw.replace(/^\n+/, "")}`;
    } else {
      next = raw; // no frontmatter and nothing to set
    }

    const changed = next !== raw;
    if (changed) {
      writeNoteFile(this.vaultPath, relPath, next);
      this.sync(); // re-resolve the note's group + re-check the graph
    }
    return { path: relPath, group: this.noteGroup(relPath), fmGroup: clean || null, changed };
  }

  /**
   * Point a whole folder (and everything under it) at one group by upserting
   * its folder default in groups.md; an empty group removes the default so
   * the folder falls back to parent defaults / public. Subfolders inherit
   * automatically (deepest match wins). Per-note `group:` frontmatter still
   * beats the default, so notes carrying a different override are returned;
   * pass clearOverrides to strip those lines and make the subtree uniform.
   */
  setFolderGroup(folder, group, { clearOverrides = false } = {}) {
    const rel = String(folder ?? "").trim().replace(/^\/+|\/+$/g, "");
    if (!rel) throw new Error("folder is required");
    if (!fs.existsSync(path.join(this.vaultPath, rel))) throw new Error(`No such folder in vault: ${rel}`);
    const clean = typeof group === "string" ? group.trim().toLowerCase() : "";
    if (clean && !/^[a-z0-9][\w-]*$/.test(clean)) {
      throw new Error(`Invalid group name: ${group} (letters/digits/dashes/underscores, starting with a letter or digit)`);
    }

    const structured = serializeGroups(this.groupsConfig());
    structured.folderDefaults = structured.folderDefaults.filter((d) => d.folder !== rel);
    if (clean) {
      structured.folderDefaults.push({ folder: rel, group: clean });
      if (!structured.groups[clean]) structured.groups[clean] = []; // new names come into existence traitless
    }
    this.saveGroupsConfig(structured);

    // Notes beneath whose own frontmatter overrides the new default.
    const overrides = [];
    for (const p of listMarkdownFiles(this.vaultPath)) {
      if (!p.startsWith(rel + "/")) continue;
      try {
        const { fmGroup } = parseNote(this.vaultPath, p);
        if (fmGroup && fmGroup !== clean) overrides.push({ path: p, group: fmGroup });
      } catch {}
    }
    if (clearOverrides) for (const o of overrides) this.setGroup(o.path, "");
    return { folder: rel, group: clean || null, overrides, cleared: clearOverrides && overrides.length > 0 };
  }

  /**
   * Manually link two EXISTING notes, both directions ([[wikilink]] appended
   * to each file's Related line). An edit to existing content, so it applies
   * immediately — no queue (plan Section 4.3: "updating an existing link"
   * class of change).
   */
  linkNotes(sourceRel, targetRel) {
    for (const p of [sourceRel, targetRel]) {
      if (!fs.existsSync(path.join(this.vaultPath, p))) throw new Error(`No such note in vault: ${p}`);
    }
    if (sourceRel === targetRel) throw new Error("Can't link a note to itself");

    // Link-group rules (groups.md): each direction is checked independently —
    // e.g. private -> public may be allowed while public -> private is not,
    // in which case only the allowed direction is written.
    const cfg = this.groupsConfig();
    const sourceGroup = this.noteGroup(sourceRel, cfg);
    const targetGroup = this.noteGroup(targetRel, cfg);
    const forward = canLink(cfg, sourceGroup, targetGroup);
    const backward = canLink(cfg, targetGroup, sourceGroup);
    if (!forward && !backward) {
      throw new Error(
        `Link rules forbid ${sourceGroup} ↔ ${targetGroup} (${sourceRel} is ${sourceGroup}, ${targetRel} is ${targetGroup} — edit ${GROUPS_FILE} to allow it)`
      );
    }
    if (forward) this.#appendBacklink(sourceRel, targetRel);
    if (backward) this.#appendBacklink(targetRel, sourceRel);
    this.sync(); // picks the new wikilinks up into the links table
    return {
      source: sourceRel,
      target: targetRel,
      sourceGroup,
      targetGroup,
      directions: { forward, backward },
      partial: forward !== backward,
    };
  }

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
    const fmMatch = raw.match(/^---\n[\s\S]*?\n---\n?/);
    const fmBlock = fmMatch ? fmMatch[0] : "";
    const body = raw.slice(fmBlock.length);

    const notes = this.listNotes();
    const allPaths = notes.map((n) => n.path);
    // Wikipedia rule: a target the body already links to isn't linked again.
    const skipTargets = new Set(
      extractWikilinks(body).map((t) => resolveWikilink(t, allPaths)).filter(Boolean)
    );
    // Link-group rules: only offer targets this note's group may link to.
    const cfg = this.groupsConfig();
    const sourceGroup = this.noteGroup(relPath, cfg);
    const groupByPath = new Map(notes.map((n) => [n.path, n.group]));
    const terms = buildLinkTerms(notes, { excludePaths: [MASTER_INDEX] }).filter((t) =>
      canLink(cfg, sourceGroup, groupByPath.get(t.path) ?? DEFAULT_GROUP)
    );
    const { body: linkedBody, linked } = inlineLinkBody(body, terms, { selfPath: relPath, skipTargets });

    if (!linked.length) return { path: relPath, linked: [], changed: false };
    writeNoteFile(this.vaultPath, relPath, fmBlock + linkedBody);
    this.sync(); // pick the new inline links up as graph edges
    return { path: relPath, linked, changed: true };
  }

  // ---------------------------------------------------------------- search

  /**
   * Full-text search across the vault. Reads the actual .md files (they are
   * the source of truth) rather than the index, so content edited directly in
   * Obsidian is searchable immediately. Fine at personal-vault scale.
   */
  search(query) {
    this.sync();
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const results = [];
    for (const note of this.listNotes()) {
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
