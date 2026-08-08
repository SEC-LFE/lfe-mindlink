// templates.js — the Templates sub-controller (issue #47).
//
// Template files in <vault>/.mindlink/templates/*.md provide structure hints
// for AI note drafting. A template is an ordinary .md file:
//
//   ---
//   title: Meeting notes            ← frontmatter defaults the AI should use
//   tags: [meetings]
//   folder: Projects
//   group: public
//   ---
//   # {{title}}
//
//   ## Date
//   {{date}}
//
//   <!-- ai-instructions -->
//   Keep each section under five bullet points; link related notes.
//
// The engine reads/writes these files directly (files on disk are the source
// of truth, same as notes); there is no schema or index involvement. When a
// note is drafted with a template, the whole file is injected into
// draftNotePrompt as structure guidance — frontmatter defaults, {{placeholder}}
// markers, and <!-- ai-instructions --> comments all travel verbatim.

import fs from "node:fs";
import path from "node:path";

const TEMPLATES_DIR = ".mindlink/templates";
const NAME_RE = /^[A-Za-z0-9_-]+(?:\.md)?$/;

export class Templates {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }

  /** Absolute path of the templates dir (created on demand). */
  dir() {
    return path.join(this.vaultPath, TEMPLATES_DIR);
  }

  #resolve(name) {
    if (typeof name !== "string" || !NAME_RE.test(name.trim())) {
      throw new Error(`Invalid template name: ${name}`);
    }
    let base = name.trim();
    if (!base.endsWith(".md")) base += ".md";
    const abs = path.join(this.dir(), base);
    if (!abs.startsWith(this.dir())) throw new Error(`Invalid template name: ${name}`);
    return abs;
  }

  /** List template names (without the .md suffix), sorted. */
  listTemplates() {
    const dir = this.dir();
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3))
      .sort();
  }

  /**
   * Read one template. Returns the parsed shape the drafting path needs:
   *   { name, content, frontmatter: {title,tags,folder,group}, body }
   * Throws when the template doesn't exist.
   */
  getTemplate(name) {
    const abs = this.#resolve(name);
    if (!fs.existsSync(abs)) throw new Error(`No such template: ${name}`);
    const content = fs.readFileSync(abs, "utf-8");

    // Lightweight frontmatter parse (gray-matter is heavier than needed here
    // and this controller must not pull new deps into the CLI path).
    const fm = content.match(/^---\n([\s\S]*?)\n---\n?/);
    let frontmatter = {};
    let body = content;
    if (fm) {
      body = content.slice(fm[0].length);
      for (const line of fm[1].split("\n")) {
        const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
        if (!m) continue;
        let value = m[2].trim();
        // YAML inline list: [a, b]
        if (value.startsWith("[") && value.endsWith("]")) {
          value = value.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
        } else {
          value = value.replace(/^["']|["']$/g, "");
        }
        frontmatter[m[1]] = value;
      }
    }
    return { name: name.replace(/\.md$/, ""), content, frontmatter, body };
  }

  /**
   * Create or replace a template. `content` is the full .md file (frontmatter
   * + body). Returns { name }.
   */
  createTemplate(name, content) {
    if (typeof content !== "string" || !content.trim()) {
      throw new Error("content is required");
    }
    const abs = this.#resolve(name);
    fs.mkdirSync(this.dir(), { recursive: true });
    fs.writeFileSync(abs, content);
    return { name: name.replace(/\.md$/, ""), content };
  }

  /** Delete a template. Throws when it doesn't exist. */
  deleteTemplate(name) {
    const abs = this.#resolve(name);
    if (!fs.existsSync(abs)) throw new Error(`No such template: ${name}`);
    fs.rmSync(abs);
    return { name: name.replace(/\.md$/, ""), removed: true };
  }
}
