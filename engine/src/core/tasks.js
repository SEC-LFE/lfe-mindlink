// tasks.js — the Tasks sub-controller (issue #39).
//
// Scans all active notes for markdown checkboxes (`- [ ]`/`- [x]`),
// extracts tasks with metadata (due dates, priorities, contexts),
// and toggles individual tasks. Tasks are derived from file content
// on every scan — no schema or index changes.

import fs from "node:fs";
import path from "node:path";
import { mutateExisting } from "./noteMutation.js";

const TASK_RE = /^(\s*)-\s*\[([ xX])\]\s*(.+)$/;

/**
 * Parse a task line for metadata tokens:
 *  - `due:YYYY-MM-DD`    — due date
 *  - `!` or `!!` or `!!!` — priority (count of `!` anywhere in line)
 *  - `@context`           — context tag
 *
 * Returns an object with extracted fields and the remaining text
 * with tokens stripped.
 */
function parseMetadata(raw) {
  const meta = {};
  // Due date
  const dueMatch = raw.match(/\bdue:(\d{4}-\d{2}-\d{2})\b/i);
  if (dueMatch) {
    meta.due = dueMatch[1];
  }
  // Priority: count of consecutive `!` tokens
  const prioMatch = raw.match(/!+/g);
  if (prioMatch) {
    meta.priority = Math.max(...prioMatch.map((m) => m.length));
  }
  // Contexts: @word tokens
  const ctxMatches = raw.match(/@(\w[\w-]*)/g);
  if (ctxMatches) {
    meta.contexts = ctxMatches.map((c) => c.slice(1));
  }
  // Clean text: remove due:date, !priority, @context tokens
  let text = raw
    .replace(/\bdue:\d{4}-\d{2}-\d{2}\b/gi, "")
    .replace(/!+/g, "")
    .replace(/@\w[\w-]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) text = raw.trim();
  return { text, metadata: meta };
}

export class Tasks {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }

  /**
   * Scan all notes (active by default) for markdown checkboxes.
   *
   * @param {object} [opts]
   * @param {string} [opts.status]  — 'active' (default), 'all', etc.
   * @param {boolean} [opts.all]    — shortcut for status='all'
   * @returns {Array<{notePath, lineNumber, text, checked, metadata}>}
   */
  scanTasks(opts = {}) {
    // Same convention as query.getGraph(): read-model queries self-sync so
    // the CLI/API never sees a stale index.
    this.ctx.sync();
    const status = opts.status ?? (opts.all ? undefined : "active");
    const notes = this.ctx.indexer.listNotes({ status });
    const tasks = [];

    for (const note of notes) {
      const content = fs.readFileSync(path.join(this.vaultPath, note.path), "utf-8");
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(TASK_RE);
        if (!m) continue;
        const checked = m[2] === "x" || m[2] === "X";
        const { text, metadata } = parseMetadata(m[3]);
        tasks.push({
          notePath: note.path,
          lineNumber: i + 1, // 1-indexed like text editors
          text,
          checked,
          metadata,
        });
      }
    }

    return tasks;
  }

  /**
   * Toggle a checkbox at the given line number in a note file.
   * Operates on raw file content — immediate write, no approval.
   *
   * @param {string} relPath - vault-relative note path
   * @param {number} lineNumber - 1-indexed line to toggle
   * @returns {{changed: boolean, checked: boolean|null}}
   */
  toggleTask(relPath, lineNumber) {
    if (!relPath.toLowerCase().endsWith(".md")) throw new Error(`Not a note: ${relPath}`);
    // ADR 001: guard + mutate + sync + note-changed all live in the shared
    // envelope. Validation runs inside the mutator, before anything is written.
    return mutateExisting(this.ctx, relPath, ({ abs }) => {
      const lines = fs.readFileSync(abs, "utf-8").split("\n");
      const idx = lineNumber - 1;
      if (idx < 0 || idx >= lines.length) {
        throw new Error(`Line ${lineNumber} out of range in ${relPath} (${lines.length} lines)`);
      }
      const m = lines[idx].match(TASK_RE);
      if (!m) throw new Error(`Line ${lineNumber} in ${relPath} is not a task checkbox`);
      const nowChecked = !(m[2] === "x" || m[2] === "X");
      lines[idx] = `${m[1]}- [${nowChecked ? "x" : " "}] ${m[3]}`;
      // Issue #57: snapshot so a toggle is reversible from the version history.
      this.ctx.versions?.snapshot(relPath, "manual");
      fs.writeFileSync(abs, lines.join("\n"), "utf-8");
      return { changed: true, checked: nowChecked };
    });
  }
}
