// ingest.js — the Ingest controller (issue #8).
//
// Owns the draft/ingest pipeline: addNote (draft from a description),
// ingestFile / ingestPath (summarize an external file into a draft), and the
// shared helpers (queueDraft, source extraction, path de-duplication, the
// AI-visible-notes filter). Never writes the file — that happens in
// ApprovalQueue.approve(). Engine delegates; no ingest policy lives in Engine.
import fs from "node:fs";
import path from "node:path";
import { stripFences, today, now } from "./util.js";
import matter from "gray-matter";
import { listFolders, listIngestibleFiles, INGESTIBLE_EXTS } from "./vault/walk.js";
import { normalizeTags } from "./vault/noteIO.js";
import { slugify } from "./vault/wikilink.js";
import { proposeLinks } from "./linker.js";
import { resolveGroup, isAiRestricted } from "./groups.js";
import { embed } from "./embeddings.js";
import { draftNotePrompt, ingestNotePrompt, notebookPrompt } from "./prompts.js";

const MAX_INGEST_CHARS = 15000;

export class Ingest {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }

  /** Notes whose metadata may appear in AI prompt context (no AI-restricted groups). */
  #aiVisibleNotes(cfg = this.ctx.groupsConfig()) {
    const hidden = this.ctx.settings.hiddenFolders ?? [];
    const underHiddenFolder = (p) => hidden.some((f) => p === f || p.startsWith(`${f}/`));
    return this.ctx.indexer.listNotes().filter((n) => !isAiRestricted(cfg, n.group) && !underHiddenFolder(n.path));
  }

  /**
   * Core loop step 1-3 (plan Section 4.2): draft via adapter, propose links,
   * queue for approval. Never writes the file — that happens in approve().
   * @param {string} description  what to write about
   * @param {{template?: string}} [opts]  issue #47: optional structure
   *   template name from .mindlink/templates/ — its content is injected into
   *   draftNotePrompt as guidance.
   */
  async addNote(description, { template } = {}) {
    this.ctx.sync(); // reconcile-on-read so the linker sees current reality
    await this.ctx.ensureEmbeddings();
    const ai = await this.ctx.adapter();
    const folders = listFolders(this.vaultPath);
    const existingNotes = this.#aiVisibleNotes();

    let tplContent = null;
    if (template) {
      tplContent = this.ctx.templates.getTemplate(template).content;
    }

    const { content: raw } = await ai.generate(
      draftNotePrompt({ description, folders, existingNotes, today: today(), template: tplContent })
    );
    return this.#queueDraft(raw, { folders, reason: description });
  }

  /**
   * Expand a topic into a small connected notebook: multiple queued drafts
   * whose bodies reference each other with [[links]].
   */
  async createNotebook(topic) {
    this.ctx.sync();
    const ai = await this.ctx.adapter();
    const folders = listFolders(this.vaultPath);
    const existingNotes = this.#aiVisibleNotes();
    const folder = folders.includes("Concepts") ? "Concepts" : folders[0] ?? "";

    const { content: raw } = await ai.generate(
      notebookPrompt({ topic, folders: [folder, ...folders] })
    );
    const cleaned = stripFences(raw);
    let notebook;
    try {
      const fenceMatch = cleaned.match(/```notebook\n([\s\S]*?)```/);
      const payload = fenceMatch ? fenceMatch[1] : cleaned;
      notebook = JSON.parse(payload);
    } catch {
      throw new Error("Notebook generation failed: AI returned invalid notebook JSON");
    }

    const folderBase =
      typeof notebook.folder === "string" && notebook.folder.trim()
        ? notebook.folder.trim()
        : folder;
    const topicSlug = slugify(typeof notebook.topic === "string" ? notebook.topic : topic) || slugify(topic) || "notebook";
    const notes = Array.isArray(notebook.notes) ? notebook.notes.slice(0, 6) : [];
    const queued = [];
    const topicRoot = path.posix.join(folderBase, topicSlug);

    // Ensure the notebook folder exists even before approval writes files.
    fs.mkdirSync(path.join(this.vaultPath, topicRoot), { recursive: true });

    // Determine which note paths we plan to use, so relative references in
    // one note's body can point to another note in the same notebook.
    const plannedPaths = notes.map((note) => {
      const title = typeof note.title === "string" ? note.title.trim() : "Untitled";
      const slug = slugify(title) || "note";
      return path.posix.join(topicRoot, `${slug}.md`);
    });

    const titleToPlanned = new Map();
    notes.forEach((note, i) => {
      const title = typeof note.title === "string" ? note.title.trim() : `Note ${i + 1}`;
      const key = title.toLowerCase();
      if (!titleToPlanned.has(key)) titleToPlanned.set(key, plannedPaths[i]);
    });

    for (let i = 0; i < notes.length; i++) {
      const note = notes[i];
      const title =
        typeof note.title === "string" && note.title.trim()
          ? note.title.trim()
          : `Note ${i + 1}`;
      const tags = normalizeTags(note.tags).slice(0, 6);
      const relPath = plannedPaths[i];
      let body = typeof note.content_md === "string" ? note.content_md : `# ${title}\n\n_Generated notebook note._`;

      body = body.replace(/\[\[([^\[\]]+)\]\]/g, (_, rawTarget) => {
        const target = rawTarget.toLowerCase();
        const planned = titleToPlanned.get(target);
        if (planned) return `[[${planned}]]`;
        return `[[${rawTarget}]]`;
      });

      const content = matter.stringify(body.replace(/^\n+/, ""), {
        title,
        tags,
        created: today(),
        notebook: topic,
      });

      const draftGroup = resolveGroup(this.ctx.groupsConfig(), relPath, null);
      const draftVector = await embed(`${title}\n${body}`);
      const links = proposeLinks(this.db, { title, tags, content: body, embedding: draftVector }, {
        sourceGroup: draftGroup,
        config: this.ctx.groupsConfig(),
      });
      const id = this.db
        .prepare(
          `INSERT INTO approval_queue
             (proposed_path, proposed_title, proposed_content, proposed_tags, proposed_links, reason, created_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`
        )
        .run(
          relPath,
          title,
          content,
          JSON.stringify(tags),
          JSON.stringify(links.map((l) => l.path)),
          `${topic} notebook · ${title}`,
          now()
        )
        .lastInsertRowid;
      queued.push({ id: Number(id), path: relPath, title, tags, links, content, reason: topic });
    }

    return { topic, folder: folderBase, notes: queued };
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
    const cfg = this.ctx.groupsConfig();
    const draftGroup = resolveGroup(cfg, relPath, typeof data.group === "string" ? data.group : null);

    const draftVector = await embed(`${title}\n${body}`);
    const links = proposeLinks(this.db, { title, tags, content: body, embedding: draftVector }, {
      sourceGroup: draftGroup,
      config: cfg,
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

    this.ctx.sync();
    await this.ctx.ensureEmbeddings();
    const ai = await this.ctx.adapter();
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
    return listIngestibleFiles(this.vaultPath, { startRel: path.relative(this.vaultPath, dir) || "" });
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
}

// `now()` is used in #queueDraft for the approval_queue created_at column.
