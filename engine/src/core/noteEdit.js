// noteEdit.js — the NoteEdit controller (issue #15).
//
// Owns every mutation of an EXISTING note: the AI-consent gate, the
// frontmatter write + re-index sequence, and the Wikipedia-style link
// realization. These four paths used to re-implement the two-tier safety
// machinery inline inside the Engine facade; now they live in one module
// behind the same ctx the other sub-controllers receive (issue #8).
//
// Frontmatter edits live here (setTags) AND in Groups (setGroup) on purpose:
// both are "rewrite one frontmatter entry of an existing note, then re-sync"
// operations, so the seam is consistent — Engine delegates to whichever
// controller owns the field (issue #15). The AI-consent gate, by contrast,
// exists in exactly one place (editNote below).
import fs from "node:fs";
import path from "node:path";
import {
  extractWikilinks,
  resolveWikilink,
  readFileRaw,
  writeNoteFile,
  splitFrontmatter,
  setFrontmatterField,
  normalizeTags,
} from "./vault.js";
import {
  inlineLinkBody,
  buildLinkTerms,
  filterLinkableTerms,
  buildPathGroupMap,
} from "./linker.js";
import { editNotePrompt } from "./prompts.js";
import { stripFences } from "./util.js";
import { isAiRestricted, DEFAULT_GROUP } from "./groups.js";
import { MASTER_INDEX } from "./indexer.js";

export class NoteEdit {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }

  /**
   * Small-edit path (plan Section 4.3): modifies an existing file directly,
   * no approval queue — only new files require approval.
   *
   * AI-restricted notes (private/hidden group traits): editing sends the
   * note's full content to the AI provider, so it needs the user's explicit
   * per-call consent — callers pass allowPrivate after asking. The thrown
   * error carries code AI_CONSENT_REQUIRED so interfaces can offer that.
   *
   * This is the ONLY place the AI-consent gate lives (issue #15).
   */
  async editNote(relPath, instruction, { allowPrivate = false } = {}) {
    this.ctx.sync();
    const abs = path.join(this.vaultPath, relPath);
    if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath}`);

    const cfg = this.ctx.groupsConfig();
    const group = this.ctx.engine.noteGroup(relPath, cfg);
    if (isAiRestricted(cfg, group) && !allowPrivate) {
      const err = new Error(`"${relPath}" is in the ${group} group — sending it to the AI needs your approval`);
      err.code = "AI_CONSENT_REQUIRED";
      err.group = group;
      throw err;
    }

    const before = readFileRaw(this.vaultPath, relPath);
    const ai = await this.ctx.adapter();
    const { content: raw } = await ai.generate(editNotePrompt({ path: relPath, content: before, instruction }));
    const after = stripFences(raw);
    if (!after.trim()) throw new Error("Adapter returned empty content; edit aborted, file untouched");
    if (after.trim() === before.trim()) return { path: relPath, before, after: before, changed: false };

    writeNoteFile(this.vaultPath, relPath, after);
    this.ctx.sync(); // re-index the changed title/tags/links immediately
    await this.ctx.ensureEmbeddings(); // keep this note's semantic vector current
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
    this.ctx.sync();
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
    if (changed) this.ctx.sync(); // pick the new tags up into the index
    return { path: relPath, tags: clean, changed };
  }

  /**
   * Wikipedia-style inline linking for an EXISTING note: first mention of
   * any known note's title/name in the body becomes an inline [[link|term]].
   * An edit to an existing file, so it applies immediately (plan §4.3).
   */
  autolinkNote(relPath) {
    this.ctx.sync();
    const abs = path.join(this.vaultPath, relPath);
    if (!fs.existsSync(abs)) throw new Error(`No such note in vault: ${relPath}`);

    const raw = readFileRaw(this.vaultPath, relPath);
    // Preserve the original frontmatter block verbatim — re-serializing via
    // gray-matter mangles things like unquoted dates.
    const { frontmatter, body } = splitFrontmatter(raw);

    const notes = this.ctx.indexer.listNotes();
    const allPaths = notes.map((n) => n.path);
    // Wikipedia rule: a target the body already links to isn't linked again.
    const skipTargets = new Set(
      extractWikilinks(body).map((t) => resolveWikilink(t, allPaths)).filter(Boolean)
    );
    // Link-group rules: only offer targets this note's group may link to.
    const cfg = this.ctx.groupsConfig();
    const sourceGroup = this.ctx.engine.noteGroup(relPath, cfg);
    const terms = filterLinkableTerms(
      buildLinkTerms(notes, { excludePaths: [MASTER_INDEX] }),
      sourceGroup,
      buildPathGroupMap(notes),
      cfg
    );
    const { body: linkedBody, linked } = inlineLinkBody(body, terms, { selfPath: relPath, skipTargets });

    if (!linked.length) return { path: relPath, linked: [], changed: false };
    writeNoteFile(this.vaultPath, relPath, frontmatter + linkedBody);
    this.ctx.sync(); // pick the new inline links up as graph edges
    return { path: relPath, linked, changed: true };
  }
}
