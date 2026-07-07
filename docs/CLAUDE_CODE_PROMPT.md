# Vaultmind — Claude Code Build Prompt

Paste everything below into Claude Code once you've `cd`'d into this repo.

---

I'm building Vaultmind: an AI-assisted, self-linking knowledge vault built on top of Obsidian. Read `docs/plan.md` first — it's the full design doc and is the source of truth for every decision below. This repo is a scaffold, not a working app; your job is to build it out.

## What already exists (don't redesign these, extend them)
- `engine/db/schema.sql` — the SQLite schema (notes, tags, links, approval_queue)
- `engine/db/index.js` — DB open/init helper
- `engine/src/ai/adapter.js` — the provider-agnostic `AIAdapter` base class
- `engine/src/ai/claude.js` — the Claude implementation of that adapter
- `engine/src/cli.js` — CLI skeleton with `init`, `add`, `approvals` commands (incomplete)
- `interface/index.html` — the approved UI design (graph + chat), currently static/unwired
- `src-tauri/` — Tauri shell config and a main.rs stub that doesn't yet spawn the engine
- `vault/` — a small seed vault with real sample notes for testing

## Build order

Work through these in order. Don't skip ahead to the interface or packaging before the core loop actually works end-to-end from the CLI — that sequencing is deliberate (see plan Section 5, Phases 0–2).

### 1. Finish the core loop (CLI-only, no UI yet)
- Implement the **linker**: given a note's content/tags, propose links to existing notes in the SQLite index using tag/keyword overlap first (plan Section 5, Phase 1 — do NOT jump to embeddings yet, that's Phase 2).
- Wire the `add` CLI command to actually:
  1. draft via the AI adapter
  2. run the linker against the index
  3. insert a row into `approval_queue` (don't write the file yet)
  4. print the draft, proposed tags, and proposed links clearly
- Add an `approve <id>` CLI command that: writes the approved draft as a real `.md` file into the vault (with frontmatter), inserts it into the `notes` table, inserts rows into `links` for each proposed link, and updates `approval_queue.status` to `'approved'`.
- Add a `discard <id>` command that just marks the queue row as `'discarded'`.
- Add a small-edit path per plan Section 4.3: a command (e.g. `edit <notePath> <instruction>`) that modifies an *existing* file directly (via the AI adapter) without touching the approval queue at all, since edits to existing content don't require approval — only new files do.
- Test this whole loop against the seed `vault/` folder before moving on. I should be able to run `add`, see a draft, `approve` it, and see the real `.md` file appear with correct frontmatter and working `[[wikilinks]]` when I open the vault in actual Obsidian.

### 2. Reconcile-on-read
- Add a `sync` CLI command that walks the vault's actual `.md` files and reconciles them against the SQLite index — this covers the "metadata drift" risk in plan Section 7 (someone editing a file directly in Obsidian, bypassing the engine). It should update `notes`/`links` to match what's actually on disk, treating the files as the source of truth.

### 3. Wire the interface to the real engine
- The HTML/CSS/JS in `interface/index.html` is the approved design — keep its visual language (see plan Section 8.2) but replace its hardcoded example nodes/messages with real data from the engine.
- Decide on and implement the simplest viable bridge between the static interface and the Node engine (e.g. the engine exposes a small local HTTP/WebSocket API on localhost that the interface's JS calls). Keep this simple; this is a personal single-user tool, not a hardened API.
- The graph view should render actual notes and links from the SQLite index. The chat panel should send requests through to the same `add`/`edit` logic the CLI uses — CLI and chat must share the same underlying functions, not duplicate logic.
- Pending approvals should show up in both the graph (as the dashed/pending-style node already designed) and the Approvals tab.

### 4. Tauri packaging
- Get `src-tauri/src/main.rs` actually spawning the Node engine as a sidecar process on startup and shutting it down cleanly on window close, per plan Section 9.1.
- Package the engine as a single executable (plan Section 9.1 mentions `pkg` or Node's built-in single-executable-application support — pick whichever is more stable right now and note which you chose).
- Confirm `npm run tauri:dev` launches the app, starts the sidecar, and the interface can talk to it.
- Don't worry about producing signed/notarized installers yet — a working dev build on both Windows and Linux is the goal for this pass. Cross-compiling from Linux to Windows is the more reliable direction if only one build machine is available (plan Section 9.2).

### 5. Provider flexibility (only after the above works)
- Add a second `AIAdapter` implementation (a local model via Ollama is the plan's suggestion) to confirm the adapter abstraction actually holds up under a second real backend, per plan Section 5, Phase 3.

## Ground rules
- Follow the two-tier approval model exactly as specified: anything that creates a new file waits for approval; anything that only edits existing content applies immediately. Don't blur this line even if it seems more convenient — it's a deliberate safeguard from plan Section 4.3 and Section 7.
- Keep the vault as plain, valid Obsidian-compatible Markdown at all times — frontmatter and `[[wikilinks]]` should work if I open the vault directly in real Obsidian, with no plugin required.
- Keep the CLI and the interface calling into the same shared engine functions. No logic duplicated between them.
- Ask me before making a decision that isn't already settled in `docs/plan.md` — don't silently pick a different library, schema change, or architectural approach than what's documented there. If you think the plan is wrong about something, say so and why, rather than quietly deviating.
