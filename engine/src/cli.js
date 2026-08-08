#!/usr/bin/env node
// LFE Mindlink CLI. Every command is a thin wrapper over the shared Engine in
// src/core/engine.js — the chat interface calls the same functions
// (plan Section 4.1: CLI and chat drive the same underlying engine).
import { Command } from "commander";
import path from "node:path";
import { Engine } from "./core/engine.js";

// Pick up ANTHROPIC_API_KEY etc. from a .env in the working directory.
try {
  process.loadEnvFile(path.join(process.cwd(), ".env"));
} catch {}

const program = new Command();

program
  .name("mindlink")
  .description("AI-assisted, self-linking Obsidian vault manager")
  .version("0.1.0");

function withEngine(fn) {
  return async (vaultPath, ...args) => {
    const engine = new Engine(vaultPath);
    try {
      await fn(engine, ...args);
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exitCode = 1;
    } finally {
      engine.close();
    }
  };
}

program
  .command("init")
  .description("Initialize the LFE Mindlink index for a vault directory")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const result = engine.sync();
      console.log(`Initialized LFE Mindlink index at ${engine.dbPath}`);
      console.log(`Indexed ${result.notes} notes, ${result.links} links.`);
    })
  );

program
  .command("sync")
  .description("Reconcile the index against the vault's actual .md files (files win)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const result = engine.sync();
      console.log(
        `Synced: ${result.notes} notes, ${result.links} links, ${result.removed} stale entries removed.` +
        (result.linkmap ? ` Linkmap inline-linked ${result.linkmap} note(s).` : "")
      );
    })
  );

program
  .command("search")
  .description("Full-text search across the vault's notes")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<query>", "text to search for")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, query, opts) => {
      const results = engine.search(query);
      if (opts.json) { console.log(JSON.stringify(results, null, 2)); return; }
      if (!results.length) {
        console.log(`No matches for "${query}".`);
        return;
      }
      for (const r of results) {
        console.log(`${r.path}  (${r.title})`);
        for (const m of r.matches) console.log(`  ${m.line}: ${m.text}`);
      }
    })
  );

program
  .command("embed")
  .description("Compute/refresh semantic embeddings used by the linker (Phase 2)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const result = await engine.ensureEmbeddings();
      console.log(`Embedded ${result.updated} of ${result.total} notes (rest already up to date).`);
    })
  );

program
  .command("add")
  .description("Describe a new concept; drafts a note and queues it for approval")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<description>", "what to write about, in plain language")
  .option("--template <name>", "structure template from .mindlink/templates/ to guide the draft (issue #63)")
  .action(
    withEngine(async (engine, description, opts) => {
      const item = await engine.addNote(description, { template: opts.template });
      console.log(`--- DRAFT #${item.id} (queued for approval, nothing written yet) ---\n`);
      console.log(item.content);
      console.log(`--- proposed file:  ${item.path}`);
      console.log(`--- proposed tags:  ${item.tags.map((t) => `#${t}`).join(" ") || "(none)"}`);
      if (item.links.length) {
        console.log("--- proposed links:");
        for (const l of item.links) {
          console.log(`      -> ${l.path}  (score ${l.score}: ${l.reasons.join("; ")})`);
        }
      } else {
        console.log("--- proposed links: (none found)");
      }
      console.log(`\nRun \`mindlink approve <vault> ${item.id}\` to write it, or \`discard <vault> ${item.id}\`.`);
    })
  );

program
  .command("ingest")
  .description("Import an existing .txt/.md/.pdf file (or a folder of them) into the approval queue")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<sourcePath>", "external file or folder to ingest (Phase 4, plan Section 5)")
  .action(
    withEngine(async (engine, sourcePath) => {
      const { queued, errors } = await engine.ingestPath(sourcePath, {
        onProgress: ({ file, index, total }) => console.log(`[${index}/${total}] ${file}`),
      });
      for (const item of queued) {
        console.log(`--- DRAFT #${item.id} from ${item.source} -> ${item.path} (queued, nothing written yet)`);
      }
      if (errors.length) {
        console.log(`\n${errors.length} file(s) skipped:`);
        for (const e of errors) console.log(`  ${e.path}: ${e.error}`);
      }
      console.log(`\nQueued ${queued.length} draft(s). Review with \`approvals\`, then \`approve-all\` or \`approve <id>\`.`);
    })
  );
program
  .command("approvals")
  .description("List notes pending approval")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, opts) => {
      const rows = engine.listApprovals();
      if (opts.json) { console.log(JSON.stringify(rows, null, 2)); return; }
      if (rows.length === 0) {
        console.log("No notes pending approval.");
        return;
      }
      console.table(
        rows.map((r) => ({
          id: r.id,
          path: r.proposed_path,
          title: r.proposed_title,
          links: r.proposed_links.length,
          created: r.created_at,
        }))
      );
    })
  );

program
  .command("approve")
  .description("Write an approved draft into the vault and wire its links")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<id>", "approval queue entry id")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, id, opts) => {
      const result = engine.approve(Number(id));
      if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
      console.log(`Approved: wrote ${result.path}`);
      for (const target of result.links) console.log(`  linked <-> ${target}`);
    })
  );

program
  .command("discard")
  .description("Discard a pending draft without writing anything")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<id>", "approval queue entry id")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, id, opts) => {
      const result = engine.discard(Number(id));
      if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
      console.log(`Discarded draft #${result.id} (${result.path}).`);
    })
  );


program
  .command("approve-all")
  .description("Batch-approve pending drafts (plan Section 5, Phase 4 'batch-review')")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("[ids]", "comma-separated queue ids; omit to approve every pending draft")
  .action(
    withEngine(async (engine, ids) => {
      const list = ids ? ids.split(",").map(Number) : engine.listApprovals("pending").map((r) => r.id);
      if (!list.length) {
        console.log("No pending drafts to approve.");
        return;
      }
      const { approved, errors } = engine.approveMany(list);
      for (const r of approved) console.log(`Approved: wrote ${r.path}`);
      for (const e of errors) console.log(`  #${e.id}: ${e.error}`);
      console.log(`\n${approved.length} approved, ${errors.length} failed.`);
    })
  );

program
  .command("discard-all")
  .description("Batch-discard pending drafts (plan Section 5, Phase 4 'batch-review')")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("[ids]", "comma-separated queue ids; omit to discard every pending draft")
  .action(
    withEngine(async (engine, ids) => {
      const list = ids ? ids.split(",").map(Number) : engine.listApprovals("pending").map((r) => r.id);
      if (!list.length) {
        console.log("No pending drafts to discard.");
        return;
      }
      const { discarded, errors } = engine.discardMany(list);
      console.log(`Discarded ${discarded.length} draft(s), ${errors.length} failed.`);
      for (const e of errors) console.log(`  #${e.id}: ${e.error}`);
    })
  );

program
  .command("edit")
  .description("Apply a small edit to an EXISTING note immediately (no approval needed)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. AI/rag-pipelines.md")
  .argument("<instruction>", "what to change, in plain language")
  .action(
    withEngine(async (engine, notePath, instruction) => {
      const result = await engine.editNote(notePath, instruction);
      if (!result.changed) {
        console.log(`No changes made to ${result.path}.`);
        return;
      }
      console.log(`Edited ${result.path}:`);
      printDiff(result.before, result.after);
    })
  );

program
  .command("index-folders")
  .description("Generate/refresh an index.md in every non-empty folder (new ones queue for approval)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const r = engine.generateFolderIndexes();
      console.log(`${r.folders} non-empty folder(s) scanned.`);
      if (r.queued.length) console.log(`Queued ${r.queued.length} new index(es) for approval — review with \`approvals\`, then \`approve-all\`.`);
      if (r.updated.length) console.log(`Refreshed ${r.updated.length} existing index(es) in place.`);
      if (r.skipped.length) console.log(`Left ${r.skipped.length} hand-written index.md file(s) untouched: ${r.skipped.join(", ")}`);
      if (r.removed.length) console.log(`Removed ${r.removed.length} orphaned generated index(es) at unlinkable paths: ${r.removed.join(", ")}`);
      for (const e of r.errors) console.log(`  error in ${e.folder || "(root)"}: ${e.error}`);
      if (!r.queued.length && !r.updated.length) console.log("Everything already up to date.");
    })
  );

program
  .command("config")
  .description("View or change per-vault settings (provider, ollamaHost, ollamaModel, claudeModel)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("[key]", "setting to change; omit to list current settings")
  .argument("[value]", "new value for the setting")
  .action(
    withEngine(async (engine, key, value) => {
      if (!key) {
        for (const [k, v] of Object.entries(engine.getSettings())) console.log(`${k} = ${v}`);
        return;
      }
      if (value === undefined) {
        console.log(`${key} = ${engine.getSettings()[key] ?? "(not a known setting)"}`);
        return;
      }
      const updated = engine.updateSettings({ [key]: value });
      console.log(`Set ${key} = ${updated[key]} (saved to .mindlink/settings.json)`);
    })
  );

program
  .command("linkmap")
  .description("Show the vault's linkmap rules (word -> note, applied on every sync, no AI); creates a template if missing")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const { existsSync, writeFileSync, readFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const { parseLinkmap } = await import("./core/linker.js");
      const { resolveWikilink } = await import("./core/vault/wikilink.js");
      const file = join(engine.vaultPath, "linkmap.md");
      if (!existsSync(file)) {
        writeFileSync(file, [
          "---", "title: Linkmap", "tags: [linkmap]", "---", "",
          "# Linkmap", "",
          "Deterministic auto-link rules — no AI involved. On every sync, the FIRST",
          "mention of each word below becomes an inline [[link]] to its note (skipped",
          "if the note already links there). One rule per line, like this:", "",
          "```", "- pfsense -> [[Cybersecurity/home-lab]]", "- SIEM: [[Cybersecurity/home-lab]]", "```", "",
          "Rules go below (the fenced example above is ignored):", "",
        ].join("\n"), "utf-8");
        console.log(`Created ${file} — add your rules there, then run \`sync\`.`);
        return;
      }
      const entries = parseLinkmap(readFileSync(file, "utf-8"));
      if (!entries.length) {
        console.log(`No rules in ${file} yet. Add lines like: - pfsense -> [[Cybersecurity/home-lab]]`);
        return;
      }
      const allPaths = engine.listNotes().map((n) => n.path);
      for (const e of entries) {
        const resolved = resolveWikilink(e.target, allPaths);
        console.log(`  "${e.term}" -> ${resolved ?? `${e.target}  (UNRESOLVED — no such note, rule skipped)`}`);
      }
    })
  );

program
  .command("groups")
  .description("Show the vault's link groups, folder defaults, and link rules (groups.md); creates a template if missing")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const { existsSync, writeFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const { groupsTemplate, GROUPS_FILE } = await import("./core/groups.js");
      const file = join(engine.vaultPath, GROUPS_FILE);
      if (!existsSync(file)) {
        writeFileSync(file, groupsTemplate(), "utf-8");
        console.log(`Created ${file} — add folder defaults and link rules there, then run \`sync\`.`);
        return;
      }
      const g = engine.getGroups();
      console.log("Groups:");
      for (const [name, traits] of Object.entries(g.groups)) {
        console.log(`  ${name}${traits.length ? `  (${traits.join(", ")})` : ""}`);
      }
      if (g.folderDefaults.length) {
        console.log("Folder defaults:");
        for (const d of g.folderDefaults) console.log(`  ${d.folder}/ -> ${d.group}`);
      }
      console.log("Link rules (any group may always link within itself; no rule = itself + public):");
      for (const [src, targets] of Object.entries(g.rules)) {
        console.log(`  ${src} -> ${targets.join(", ") || "(nothing else)"}`);
      }
      const counts = new Map();
      for (const n of engine.listNotes()) counts.set(n.group, (counts.get(n.group) ?? 0) + 1);
      console.log(`Notes per group: ${[...counts].map(([name, c]) => `${name} ${c}`).join(", ") || "(no notes)"}`);
      const violations = engine.linkViolations();
      if (violations.length) {
        console.log(`Violations — ${violations.length} existing link(s) the current rules forbid (files untouched; edit the notes or the rules):`);
        for (const v of violations) {
          console.log(`  ${v.source} (${v.sourceGroup}) -> ${v.target} (${v.targetGroup})`);
        }
      } else {
        console.log("No existing links violate the current rules.");
      }
    })
  );
program
  .command("autolink")
  .description("Wikipedia-style: turn first mentions of known note names into inline [[links]] (immediate)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. AI/rag-pipelines.md")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, notePath, opts) => {
      const r = engine.autolinkNote(notePath);
      if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
      if (!r.changed) {
        console.log(`No new inline links found for ${r.path}.`);
        return;
      }
      console.log(`Inline-linked ${r.linked.length} term(s) in ${r.path}:`);
      for (const l of r.linked) console.log(`  "${l.term}" -> ${l.path}`);
    })
  );

program
  .command("trash")
  .description("Move a note to trash (soft-delete, restorable)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. Projects/finance-app.md")
  .action(
    withEngine(async (engine, notePath) => {
      const r = engine.setNoteStatus(notePath, "trashed");
      console.log(`Trashed ${r.path}`);
    })
  );

program
  .command("archive")
  .description("Archive a note (hidden from graph/search by default, restorable)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. Projects/finance-app.md")
  .action(
    withEngine(async (engine, notePath) => {
      const r = engine.setNoteStatus(notePath, "archived");
      console.log(`Archived ${r.path}`);
    })
  );

program
  .command("pin")
  .description("Pin a note (sorted first in lists and graph)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. Projects/finance-app.md")
  .action(
    withEngine(async (engine, notePath) => {
      const r = engine.pinNote(notePath, true);
      console.log(`Pinned ${r.path}`);
    })
  );

program
  .command("unpin")
  .description("Unpin a note")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. Projects/finance-app.md")
  .action(
    withEngine(async (engine, notePath) => {
      const r = engine.pinNote(notePath, false);
      console.log(`Unpinned ${r.path}`);
    })
  );

program
  .command("color")
  .description("Set a note's color (CSS string like '#FFD23F' or 'none' to clear)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. Projects/finance-app.md")
  .argument("<color>", 'CSS color string, e.g. "#FFD23F" or "none" to clear')
  .action(
    withEngine(async (engine, notePath, color) => {
      const val = color === "none" || color === "" ? null : color;
      const r = engine.setNoteColor(notePath, val);
      console.log(`Color set on ${r.path}: ${r.color ?? "(none)"}`);
    })
  );

program
  .command("restore")
  .description("Restore a trashed or archived note back to active status")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. Projects/finance-app.md")
  .action(
    withEngine(async (engine, notePath) => {
      const r = engine.setNoteStatus(notePath, "active");
      console.log(`Restored ${r.path}`);
    })
  );

program
  .command("trash-list")
  .description("List trashed notes")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const items = engine.listTrash();
      if (!items.length) { console.log("Trash is empty."); return; }
      console.log(`Trash (${items.length}):`);
      for (const n of items) console.log(`  ${n.path}  [${n.group}]`);
    })
  );

program
  .command("empty-trash")
  .description("Permanently delete all trashed notes from disk (irreversible)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .action(
    withEngine(async (engine) => {
      const { removed } = engine.emptyTrash();
      console.log(`Empty trash: removed ${removed} note(s) permanently.`);
    })
  );
program
  .command("link")
  .description("Manually link two EXISTING notes both ways (applies immediately, no approval)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<source>", "vault-relative path, e.g. AI/rag-pipelines.md")
  .argument("<target>", "vault-relative path, e.g. Projects/finance-app.md")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, source, target, opts) => {
      const r = engine.linkNotes(source, target);
      if (opts.json) { console.log(JSON.stringify(r, null, 2)); return; }
      if (r.partial) {
        const dir = r.directions.forward ? `${r.source} -> ${r.target}` : `${r.target} -> ${r.source}`;
        console.log(`Linked one way only (${dir}) — link rules forbid the reverse (${r.sourceGroup} vs ${r.targetGroup}, see groups.md).`);
      } else {
        console.log(`Linked ${r.source} <-> ${r.target}`);
      }
    })
  );
program
  .command("list")
  .description("List notes in the vault, optionally filtered by folder prefix")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("[folder]", "optional folder prefix filter, e.g. Projects")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, folder, opts) => {
      let notes = engine.listNotes();
      if (folder) notes = notes.filter((n) => n.path.startsWith(folder + "/") || n.path.startsWith(folder));
      if (opts.json) { console.log(JSON.stringify(notes, null, 2)); return; }
      if (!notes.length) { console.log("No notes found."); return; }
      console.table(notes.map((n) => ({
        path: n.path,
        title: n.title || "",
        tags: (n.tags || []).join(","),
        group: n.group || "public",
        pinned: n.pinned ? "★" : "",
        color: n.color || "",
      })));
    })
  );
program
  .command("graph")
  .description("Dump the full graph as JSON (notes, links, pending, folders)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, opts) => {
      const g = engine.getGraph();
      console.log(JSON.stringify(g, null, 2));
    })
  );
program
  .command("backlinks")
  .description("Show notes that link TO a given note")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<path>", "vault-relative path, e.g. AI/rag-pipelines.md")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, path, opts) => {
      const g = engine.getGraph();
      const links = g.links.filter((l) => l.target === path);
      const sources = links.map((l) => ({ source: l.source, label: l.label || "" }));
      if (opts.json) { console.log(JSON.stringify(sources, null, 2)); return; }
      if (!sources.length) { console.log(`No backlinks to ${path}.`); return; }
      console.log(`Backlinks to ${path}:`);
      for (const s of sources) console.log(`  ${s.source}${s.label ? " (" + s.label + ")" : ""}`);
    })
  );
program
  .command("tags")
  .description("Set tags on a note (replaces all existing tags)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<path>", "vault-relative path, e.g. AI/rag-pipelines.md")
  .argument("<tags...>", "one or more tags to set")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, path, tags, opts) => {
      const result = engine.setTags(path, tags);
      if (opts.json) { console.log(JSON.stringify(result, null, 2)); return; }
      console.log(`Tags set on ${path}: ${tags.join(", ")}`);
    })
  );
program
  .command("reset")
  .description("Remove mindlink-generated artifacts (folder/master index.md, linkmap.md, .mindlink cache). NEVER touches your notes. Use --all or repeat --path.")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .option("--all", "remove every generated artifact")
  .option("--path <relPath>", "remove this specific generated file (repeatable)", (v, prev = []) => [...prev, v], [])
  .action(
    withEngine(async (engine, opts) => {
      const { generated } = engine.listResetCandidates();
      if (!generated.length) {
        console.log("Nothing generated to reset.");
        return;
      }
      const chosen = opts.all ? generated.map((g) => g.relPath) : opts.path;
      if (!chosen.length) {
        console.log("Generated artifacts (use --all, or --path <rel> repeatedly):");
        for (const g of generated) console.log(`  ${g.relPath}  [${g.kind}]`);
        return;
      }
      const { removed } = engine.resetGenerated(chosen);
      console.log(`Removed ${removed.length} generated file(s):`);
      for (const r of removed) console.log(`  ${r}`);
    })
  );

program
  .command("wipe")
  .description("DANGER: delete notes from the vault (irreversible). Use --path <note.md> (repeatable) for chosen notes, or --all to erase the entire vault (leaves the app configured + empty).")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .option("--path <relPath>", "delete this note (repeatable)", (v, prev = []) => [...prev, v], [])
  .option("--all", "erase EVERY note + generated file, leaving the vault empty but the app configured")
  .action(
    withEngine(async (engine, opts) => {
      if (opts.all) {
        const { removed } = engine.wipeEntireVault();
        console.log(`Reset entire vault: removed ${removed.length} file(s). The vault is now empty (settings + groups preserved).`);
        return;
      }
      if (!opts.path.length) {
        console.log("wipe requires --path <note.md> (repeatable), or --all to erase everything.");
        return;
      }
      const { removed } = engine.wipeNotes(opts.path);
      console.log(`Wiped ${removed.length} note(s):`);
      for (const r of removed) console.log(`  ${r}`);
    })
  );


program
  .command("serve")
  .description("Start the local HTTP bridge used by the desktop interface")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .option("-p, --port <port>", "port to listen on", "7440")
  .option("--no-watch", "disable the filesystem watcher for external changes")
  .action(async (vaultPath, opts) => {
    const { startServer } = await import("./server.js");
    await startServer(vaultPath, { port: Number(opts.port), noWatch: opts.watch === false });
  });

/** Minimal line diff: shows removed (-) and added (+) lines. */
function printDiff(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  const aSet = new Set(a);
  const bSet = new Set(b);
  for (const line of a) if (!bSet.has(line)) console.log(`  - ${line}`);
  for (const line of b) if (!aSet.has(line)) console.log(`  + ${line}`);
}

const tasksCmd = program
  .command("tasks")
  .description("Scan notes for markdown checkbox tasks and toggle them (derived from file content, no schema)");

tasksCmd
  .command("list")
  .description("List tasks extracted from checkboxes across active notes")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .option("--all", "scan archived/trashed notes too")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, opts) => {
      const tasks = engine.scanTasks({ all: opts.all });
      if (opts.json) {
        console.log(JSON.stringify({ tasks }, null, 2));
        return;
      }
      if (!tasks.length) {
        console.log("No tasks found.");
        return;
      }
      console.log(`${tasks.length} task(s):`);
      for (const t of tasks) {
        const state = t.checked ? "[x]" : "[ ]";
        const meta = [];
        if (t.metadata.due) meta.push(`due:${t.metadata.due}`);
        if (t.metadata.priority) meta.push(`${"!".repeat(t.metadata.priority)}`);
        for (const c of t.metadata.contexts ?? []) meta.push(`@${c}`);
        console.log(`  ${state} ${t.notePath}:${t.lineNumber}  ${t.text}${meta.length ? "  " + meta.join(" ") : ""}`);
      }
    })
  );

tasksCmd
  .command("toggle")
  .description("Toggle a checkbox task at the given line (immediate write)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. AI/rag-pipelines.md")
  .argument("<line>", "1-indexed line number of the checkbox")
  .action(
    withEngine(async (engine, notePath, line) => {
      const { changed, checked } = engine.toggleTask(notePath, Number(line));
      if (!changed) {
        console.log(`Nothing changed at ${notePath}:${line}.`);
        return;
      }
      console.log(`Toggled ${notePath}:${line} → ${checked ? "[x]" : "[ ]"}`);
    })
  );

const templatesCmd = program
  .command("templates")
  .description("Manage structure templates in .mindlink/templates/ (used by 'mindlink add --template')");

templatesCmd
  .command("list")
  .description("List available templates with descriptions")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, opts) => {
      const names = engine.listTemplates();
      if (opts.json) {
        const templates = names.map((name) => {
          const t = engine.getTemplate(name);
          return { name, description: t.frontmatter.title ?? name };
        });
        console.log(JSON.stringify({ templates }, null, 2));
        return;
      }
      if (!names.length) {
        console.log("No templates found. Create one in .mindlink/templates/ (e.g. .mindlink/templates/meeting.md).");
        return;
      }
      for (const name of names) {
        const t = engine.getTemplate(name);
        console.log(`  ${name}${t.frontmatter.title ? `  — ${t.frontmatter.title}` : ""}`);
      }
    })
  );

templatesCmd
  .command("show")
  .description("Show a template's full content (frontmatter + body)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<name>", "template name without .md")
  .action(
    withEngine(async (engine, name) => {
      const t = engine.getTemplate(name); // throws with clear message if missing
      console.log(t.content);
    })
  );

const versionsCmd = program
  .command("versions")
  .description("Version history: list snapshots of a note, restore one");

versionsCmd
  .command("list")
  .description("List versions of a note (newest first) with timestamp + source")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<notePath>", "vault-relative path, e.g. Concepts/idea.md")
  .option("--json", "output as JSON")
  .action(
    withEngine(async (engine, notePath, opts) => {
      const versions = engine.getNoteVersions(notePath, { limit: 100 });
      if (opts.json) { console.log(JSON.stringify({ versions }, null, 2)); return; }
      if (!versions.length) {
        console.log(`No versions recorded for ${notePath} (snapshots start at the first edit).`);
        return;
      }
      // Table format: id, created_at, source
      const rows = versions.map((v) => [String(v.id), v.created_at, v.source]);
      const widths = [0, 1, 2].map((i) => Math.max(...rows.map((r) => r[i].length), ["ID", "CREATED AT", "SOURCE"][i].length));
      const pad = (s, w) => s.padEnd(w);
      console.log(`  ${pad("ID", widths[0])}  ${pad("CREATED AT", widths[1])}  ${pad("SOURCE", widths[2])}`);
      for (const r of rows) console.log(`  ${pad(r[0], widths[0])}  ${pad(r[1], widths[1])}  ${pad(r[2], widths[2])}`);
      console.log(`\nRestore with: mindlink versions restore <vault> <id>`);
    })
  );

versionsCmd
  .command("restore")
  .description("Restore a note from a version (snapshots current content first; asks for confirmation)")
  .argument("<vaultPath>", "path to your Obsidian vault")
  .argument("<id>", "version id from 'mindlink versions list'")
  .action(
    withEngine(async (engine, id) => {
      const version = engine.getNoteVersion(Number(id)); // throws clear error if unknown
      console.log(`Version #${id}: ${version.path} (${version.source}, ${version.created_at})`);
      console.log("--- content to restore ---");
      console.log(version.content.slice(0, 500) + (version.content.length > 500 ? "\n… (truncated)" : ""));
      // Confirmation prompt (no readline dependency — commander can't prompt;
      // use process.stdin directly).
      const ok = await confirm(`Restore this version over the current file? [y/N] `);
      if (!ok) { console.log("Aborted — nothing changed."); return; }
      const r = engine.restoreNoteVersion(Number(id));
      console.log(`Restored ${r.path} to version #${id}.`);
    })
  );

/**
 * Ask a y/N confirmation on the terminal. True only for y/yes (case-insensitive).
 * When stdin isn't a TTY (piped), it returns false — restore stays safe.
 */
function confirm(question) {
  if (!process.stdin.isTTY) return Promise.resolve(false);
  process.stdout.write(question);
  return new Promise((resolve) => {
    process.stdin.once("data", (buf) => {
      const answer = buf.toString().trim().toLowerCase();
      resolve(answer === "y" || answer === "yes");
    });
  });
}

program.parse();
