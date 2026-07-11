# LFE Mindlink

*(formerly "Vaultmind" — that name now only appears in the historical docs (`docs/plan.md`, `docs/CLAUDE_CODE_PROMPT.md`) and this repo's folder name. Everything else is renamed; old installs keep working: `VAULTMIND_*` env vars are still honored as fallbacks for the new `MINDLINK_*` ones, an existing `.vaultmind/` data dir is auto-migrated to `.mindlink/` on first run, and folder indexes carrying the old `vaultmind-folder-index` generator marker are still recognized as generated.)*

An AI-assisted, self-linking knowledge vault built on Obsidian. Full documentation lives in [`docs/`](docs/README.md) — design rationale (`plan.md`), architecture, HTTP API and CLI references, data formats, and handover status. Read `docs/plan.md` first if anything here is ambiguous.

## Layout

```
engine/       Node.js core: AI adapter, linker, SQLite index, CLI, HTTP bridge
interface/    Standalone HTML/CSS/JS interface (graph + chat), loaded by Tauri
src-tauri/    Tauri desktop shell (Rust), launches the engine as a sidecar process
vault/        Seed Obsidian vault (plain .md files) for local testing
docs/         The full project plan this repo is built from
```

## Status

All five plan phases are implemented: core loop, reconcile-on-read, HTTP bridge, wired interface, sidecar packaging, a second AI backend (Ollama), embeddings-based linking, and ingestion of existing files. The engine's business logic lives behind `Engine` (`engine/src/core/engine.js`), which delegates to focused modules — link-group/frontmatter policy to `linker.js` (see issue #2), vault file primitives to `vault.js`, link scoring to `linker.js`, embeddings to `embeddings.js`, and the AI adapter seam to `ai/`. The CLI and the interface's chat panel call the same `Engine` methods; neither duplicates business logic.

The two-tier approval model (plan Section 4.3) is enforced throughout: anything that creates a new `.md` file waits in the approval queue — including ingested files — while edits to existing files apply immediately.

The linker (`engine/src/core/linker.js`) blends the original tag/keyword-overlap scoring with semantic similarity from local embeddings (`engine/src/core/embeddings.js`, via `@xenova/transformers`, fully offline after the model's first download) — see `docs/HANDOVER.md` Section 3 for the exact scoring weights.

## Setup

```bash
npm install
cp .env.example .env   # then add your ANTHROPIC_API_KEY
npm run cli -- init ./vault
```

## CLI

All commands take the vault path first (`npm run cli -- <command> ./vault …` or `node engine/src/cli.js <command> ./vault …`):

```bash
mindlink init <vault>                      # create/refresh the SQLite index
mindlink add <vault> "<description>"       # draft a note -> approval queue (writes nothing)
mindlink approvals <vault>                 # list pending drafts
mindlink approve <vault> <id>              # write the file, wire [[wikilinks]] + backlinks, update master index
mindlink discard <vault> <id>              # reject a draft
mindlink edit <vault> <note.md> "<change>" # AI-edit an EXISTING note immediately (no approval)
mindlink link <vault> <a.md> <b.md>        # manually wikilink two existing notes both ways (immediate)
mindlink autolink <vault> <note.md>        # Wikipedia-style: first mentions of known notes -> inline [[links]]
mindlink linkmap <vault>                   # show/create linkmap.md (word -> note rules, applied on every sync, no AI)
mindlink config <vault> [key] [value]      # view/change per-vault settings (provider, ollamaHost, …)
mindlink index-folders <vault>             # generate an index.md per folder (new ones -> approval queue)
mindlink sync <vault>                      # reconcile index against files on disk (files win)
mindlink embed <vault>                     # (re)compute semantic embeddings used by the linker
mindlink ingest <vault> <path>             # import external .txt/.md/.pdf/.docx files -> approval queue
mindlink approve-all <vault> [ids]         # batch-approve pending drafts (omit ids for all pending)
mindlink discard-all <vault> [ids]         # batch-discard pending drafts (omit ids for all pending)
mindlink serve <vault> [-p 7440]           # local HTTP bridge + serves the interface for browser dev
```

`sync` also runs automatically before every add/edit/graph read, so editing files directly in Obsidian never leaves the index stale (plan Section 7 "metadata drift").

## Interface (browser dev, no Tauri needed)

```bash
node engine/src/cli.js serve ./vault
# open http://127.0.0.1:7440
```

The interface has **two faces, one keystroke apart** (`w` toggles; last choice remembered). It opens as the **immersive cloud**: the whole vault as a 3D field of depth-faded dots and threads (hand-rolled canvas renderer, zero libraries, inspired by aicodingdictionary.com) — drag to rotate, scroll to zoom, click a note for a definition-style card with its excerpt, tags, and links (link rows refocus the cloud), with floating corner controls for search, pending approvals, chat, and the workbench. The **workbench** face is the dense daily-driver: a collapsible explorer sidebar (full-text search, folder tree, tag and link-group filter chips, right-click a folder to filter or hide it — see "Filtering & hiding folders" below), a center stage with graph / reader / settings tabs (the graph stage hosts the same 3D cloud), a chat + approvals dock, and a status bar. A command palette (`Ctrl/⌘K`) jumps to any note or runs any action from either face. Single-key shortcuts when not typing: `w` cloud⇄workbench, `g` graph, `r` reader, `s` settings, `c` chat, `a` approvals, `/` search, `e` explorer, `?` cheatsheet. The reader shows editable tags, the note's link group, and a **linked from** backlinks section. The previous graph-first UI is preserved at [`interface/classic.html`](interface/classic.html) (same engine, same endpoints).

Graph, chat, and the approvals tab all use the live engine (`/api/graph`, `/api/chat`, `/api/approvals/...`). Pending drafts appear as dashed amber dots in the cloud (clicking one opens the approvals queue), and every approval card has a **View** button that renders the full draft content before you decide.

Opening a note (explorer row, graph node, palette, or a wikilink) gives four actions in the reader header: **✎ edit file** (a raw Markdown editor — saves apply immediately since it's an edit to an existing file, and the engine refuses paths that don't already exist so it can't create files around the approval queue), **⛓ link** (pick another note to wikilink both ways, applied immediately), **⚡ auto-link** (Wikipedia-style: first mentions of known note names in the body become inline `[[links]]`), and **✦ ai edit** (pre-fills the chat with an edit request for the AI).

Linking is Wikipedia-style throughout: when a draft is approved, mentions of existing notes in its text become inline links (e.g. "applies [[AI/index|AI]] and [[Cybersecurity/index|cybersecurity]] ideas…"), and only links whose subject never appears in the body land in the `## Related` section at the end.

### Linkmap: your own auto-link rules, no AI

Create `linkmap.md` at the vault root (`mindlink linkmap <vault>` writes a template) and list rules like:

```
- pfsense -> [[Cybersecurity/home-lab]]
- SIEM: [[Cybersecurity/home-lab]]
```

On **every sync** — including the interface's background refresh, so edits made in Obsidian get linked within seconds — the first mention of each word becomes an inline `[[link|word]]`. Completely deterministic: no AI adapter is touched, no API key needed. One link per target per note; notes that already link the target are left alone (which also makes it idempotent — steady state writes nothing). Rules pointing at nonexistent notes are skipped and flagged by `mindlink linkmap`. The linkmap file itself is a normal note you can edit from Obsidian or the interface's raw editor.

## Filtering & hiding folders

Interface-only (no CLI command yet — see `docs/CLI.md`'s `config` note for
what's read-only from the command line). Two independent tools, both live in
the explorer sidebar:

**Filtering** narrows what's currently shown — folder (any depth, recursive
subtree match), tag, and link-group, combinable across the three dimensions
and shared across the explorer, search, and the 3D graph (dimmed, not
removed, in the graph — same as clicking a legend section). Click a tag or
group chip, or right-click a folder row → **Filter to this folder**, to set
one; a dismissible chip bar above the tree shows what's active, with a
**clear all**. Session-only — reloading resets it, same as everything else
filter-related.

**Hiding** is a stronger, persisted "I never want to see this" for a
folder — full suppression from the explorer, search, graph, *and* AI
context, recursive (hides the whole subtree), gated by the topbar's
**hidden** button which reveals everything hidden (folders and
hidden-trait link groups together) for the session. Right-click a folder →
**Hide this folder**, or manage the full list from Settings → "hidden
folders" (which also un-hides). Two lists combine: one shared via the
vault's `.mindlink/settings.json` (travels with the vault) and one
local-only in this browser (`vm-hidden-folders-local`, purely additive —
personal declutter that never leaves the device).

**Revealing system folders** is the opposite direction: dot-folders (and,
on Windows, real attribute-hidden folders) are invisible to *every* walk by
default — not shown, not indexed, don't count as notes at all — unless you
explicitly ask. Settings → "system / hidden folders" → **Scan for hidden
folders** lists the candidates; clicking one indexes it like any other
folder from then on (click again to un-reveal). `.git`, `node_modules`, and
OS junk are never revealable, on either platform.

## AI providers & settings

The provider can be changed three equivalent ways — all drive the same engine setting, persisted per-vault in `<vault>/.mindlink/settings.json`:

- the **Settings panel** in the interface (gear icon): provider dropdown, Ollama host/model, Claude model
- the CLI: `mindlink config <vault> provider ollama`
- launch-time env default: `MINDLINK_PROVIDER` in `.env` (used until a settings.json exists)

Providers:

- `claude` (default) — needs `ANTHROPIC_API_KEY` in `.env` (the key itself is never stored in settings.json)
- `ollama` — local model via Ollama (host/model configurable in Settings; env defaults `127.0.0.1:11434` / `llama3.1`)
- `mock` — deterministic offline stub, for testing the plumbing without any model

The Settings panel also has a **theme** section (dark / deep field / paper + accent color, stored in the browser/webview, not in the vault) and a **vault switcher** (point the running engine at a different existing vault folder — lasts until restart; the launch default stays whatever `start.sh`/`MINDLINK_VAULT` says).

## Filesystem-scale vaults & folder indexes

The vault root can be any folder — including something as big as your home
directory. Walks skip system dirs, dependency noise, dot-directories, and
anything unreadable, so a huge root stays fast (a full home-directory scan
runs in well under a second).

The Settings panel keeps **two saved roots** you can flip between with one
click: **1 · device root** (defaults to your home directory) and
**2 · personal vault** (the curated folder you launched with). Your personal
vault lives inside the device root, so switching to the device root shows one
combined graph — and the ⛓ link action there can connect a personal-vault
note to any other note on the device. Cross-tree links stay written in both
files; they render as live links whenever you're in a scope that contains
both ends (and as dimmed/dead ones when you're not — same as Obsidian would).

`mindlink index-folders <vault>` (or the Settings-panel button) generates an
`index.md` in every non-empty folder: subfolders link to their own indexes,
notes get wikilinks, other files are listed by name — the whole tree becomes a
navigable graph. First-time indexes are new files, so they queue for approval
(use `approve-all` / the batch checkboxes); re-running refreshes existing
generated indexes in place; a hand-written `index.md` is never touched.

## Ingesting existing files

`mindlink ingest <vault> <path>` runs an external file (or every ingestible file under a
folder) through the same drafting/linking pipeline as `add` — it summarizes the source into a
proper note, proposes links, and queues it for approval. Nothing is ever auto-written, including
for ingested files: they're new files, so the two-tier approval rule applies exactly the same way.
One bad file in a batch doesn't abort the rest; skipped/failed files are reported separately.

Supported formats: `.txt`, `.md`, `.pdf` (text extraction via `pdf-parse` — scanned/image-only
PDFs are reported as errors, there's no OCR), and `.docx` (via `mammoth`). Very large sources are
truncated to the first 15,000 characters before summarization. Other formats are a possible next
step, not silently supported. In the interface, big batches show live `n/total` progress on the
Ingest button (ingestion runs as a background job on the engine). Use `approve-all`/`discard-all`
(or the checkboxes in the Approvals panel) to batch-review a large import instead of going one
draft at a time.

## Desktop app

Prerequisites: Rust (`rustup`), and on Linux the Tauri system deps
(`libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev` on Debian/Ubuntu).

```bash
npm run engine:build   # package the engine sidecar binary (once, and after engine changes)
npm run tauri:dev      # launches the shell, spawns the sidecar, kills it on exit
npm run tauri:build    # installers (.msi/.nsis on Windows, .AppImage/.deb on Linux)
```

Vault location for the desktop app: `MINDLINK_VAULT` env var if set; the repo's `./vault` in dev builds; `~/Mindlink/vault` (created on first run) in installed builds.

### Engine packaging note

The engine is packaged as a single executable with **`@yao-pkg/pkg`** (the maintained fork — the original `vercel/pkg` is archived, and Node's built-in SEA support is still experimental and awkward with native addons). Two files ship alongside the binary because they can't be embedded: `better_sqlite3.node` (native addon, passed to the sidecar via bundle resources) and `schema.sql` (fallback copy). See `engine/scripts/package-engine.mjs`.

Cross-compiling from Linux to Windows is the supported direction per plan Section 9.2: `node engine/scripts/package-engine.mjs --target win` builds the `.exe` sidecar, but you must supply the Windows `better_sqlite3.node` prebuild alongside it (the script prints a reminder).
