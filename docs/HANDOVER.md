# LFE Mindlink — Handover Notes

Written 2026-07-05, at the end of the initial build session. Read this before
`plan.md` if you're picking this project up cold — it says what's actually
been built and verified vs. what's still open.

## 1. What this is

LFE Mindlink is an AI-assisted, self-linking Obsidian vault manager. A user
describes a concept in plain language; an AI adapter drafts a note; a
keyword/tag linker proposes `[[wikilinks]]` to existing notes; nothing
touches disk until the user approves it from a queue. Small edits to
*existing* notes apply immediately (no queue) — that split is the two-tier
approval model in `docs/plan.md` Section 4.3 and is the one rule that must
never be blurred.

`docs/plan.md` is the source of truth for design decisions. This file is a
status snapshot, not a replacement for it.

## 2. Architecture, in one paragraph

`Engine` (`engine/src/core/engine.js`) is the single call surface — the CLI
(`engine/src/cli.js`) and the local HTTP bridge (`engine/src/server.js`,
`127.0.0.1:7440`) are both thin wrappers that call the same `Engine` methods
— there is no duplicated business logic between them. The bridge also serves
`interface/index.html` as static files, so the UI is dev-able in a plain
browser tab without Tauri. `src-tauri/` wraps the packaged engine binary as a
sidecar process for a native desktop shell. AI access goes through an
`AIAdapter` interface (`engine/src/ai/`) with three implementations — Claude,
Ollama, Mock — selected via `MINDLINK_PROVIDER`. `Engine` is a facade: it
delegates link-group/frontmatter policy to `linker.js`, vault primitives to
`vault.js`, scoring to `linker.js`, and embeddings to `embeddings.js` (issue #2
extracted the link-group rules into `linker.js`; the `Engine` facade is
decomposed into sub-controllers (Settings, Indexer, Groups, ApprovalQueue,
Ingest, FolderIndexer, NoteEdit) behind a shared `ctx` (issues #8, #15).

engine/src/core/engine.js   Engine class — the facade; orchestrates sync,
                            addNote, approve, discard, editNote, search,
                            chat, getGraph, but delegates policies to the
                            modules below.
engine/src/core/noteEdit.js  Existing-note edits: editNote (AI-consent gate),
                            saveNote, setTags, autolinkNote — delegated from Engine.
engine/src/core/query.js     Read-model assembly: search (full-text scoring +
                            hidden-group/folder filtering) and getGraph
                            (notes/links/pending/folders) — delegated from Engine.
engine/src/core/vault.js    File-level helpers: read/write notes, parse
                            frontmatter, extract/resolve wikilinks, slugify.
engine/src/core/groupsController.js  Link-group + group/folder frontmatter edits
                            (setGroup/setFolderGroup); the other frontmatter-edit owner.
engine/src/core/linker.js   Link scoring: tag/keyword overlap blended with
                            semantic similarity from local embeddings
                            (transformers.js, fully offline after first
                            model download).
engine/src/core/embeddings.js Local semantic vectors; pack/unpack for SQLite.
engine/src/ai/*.js          adapter.js (base class), claude.js, ollama.js,
                            mock.js, index.js (factory).
engine/src/cli.js           Commander CLI, one thin action per Engine method.
engine/src/server.js        node:http JSON API + static file server for dev.
engine/src/sidecar.js       Separate entrypoint used only by the packaged
                            binary (clean esbuild entry, creates vault dir
                            if missing, handles SIGINT/SIGTERM).
engine/db/schema.sql        SQLite schema — a cache/index only; files on
engine/db/index.js          disk are always the source of truth.
interface/index.html        Single-file HTML/CSS/JS UI: graph, chat,
                            notes list, full-text search, approvals,
                            settings — all against the same HTTP API.
src-tauri/                  Tauri 2 shell; spawns the packaged engine as a
                            sidecar; capabilities restricted to
                            `core:default` (webview never gets shell/fs
                            permissions — it only talks to the sidecar over
                            localhost HTTP).
start.sh                    One-shot launcher: install deps if needed, init
                            vault, start engine in background, wait for
                            health check, open browser, clean up on exit.
```

## 3. Status against `docs/plan.md` Section 5 phases

| Phase | Status |
|---|---|
| 0 — Foundations (vault structure, schema, Claude adapter) | Done |
| 1 — Core loop, manual trigger (CLI add/approve/discard/edit, keyword linker) | Done |
| 2 — Chat interface & dedicated app, incl. embeddings-based linker | Done |
| 3 — Provider flexibility (Ollama) | Done |
| 4 — Ingestion of existing/outside files | Done (`.txt`/`.md`/`.pdf`; the PDF fast-follow shipped via `pdf-parse` v2 — text extraction only, no OCR, 15k-char cap before summarization) |

**All five phases are now implemented.** Two decisions were needed that
plan.md doesn't specify a library/scope for (confirmed with the project
owner before building, per the "don't silently deviate" ground rule):

- **Embeddings source**: local/offline via `@xenova/transformers`
  (`Xenova/all-MiniLM-L6-v2`, `engine/src/core/embeddings.js`), not Ollama's
  embeddings endpoint or Voyage AI. Chosen so link quality doesn't depend on
  which AI provider is configured. First run downloads the model (~90MB);
  every run after that is fully offline. `Engine.ensureEmbeddings()` embeds
  incrementally (only notes whose content_hash changed) and is called from
  `addNote()`/`editNote()`/`ingestFile()`, plus exposed directly via
  `mindlink embed <vault>` / `POST /api/embed` for bulk pre-computation.
  The linker (`linker.js`) blends this with the original scoring rather than
  replacing it: shared tags (+3 each), verbatim title mention (+3), keyword
  overlap (+1 each), and now cosine similarity scaled up to +10 once it
  clears a 0.35 threshold.
- **Ingestion scope**: `.txt`/`.md` only for the first pass, PDF deliberately
  deferred (confirmed choice, not a silent cut). `Engine.ingestFile()` /
  `ingestPath()` read an external file or walk a folder, summarize each
  through `ingestNotePrompt()` (`prompts.js`), and queue via the same
  `#queueDraft()` path `addNote()` uses — ingested files still stop at the
  approval queue, no different from any other new file. Batch review (plan's
  own phrase, "rather than one-by-one") is `approveMany()`/`discardMany()`,
  exposed as `mindlink approve-all`/`discard-all` and
  `POST /api/approvals/batch`, plus checkboxes + "select all" in the
  interface's Approvals panel.

Post-build fixes done on top of the phase work, all against real UI testing
(see §5): one-shot launcher (`start.sh`), CSS/API-routing bugs that broke
most buttons, a note reader (click a graph node or notes-list row to view
rendered Markdown with clickable wikilinks), real full-text content
search (reads actual file bodies, not just the SQLite index, so manual
Obsidian edits are searchable immediately), and manual editing from the
interface: `Engine.saveNote()` (raw-Markdown editor in the reader panel;
refuses paths that don't exist, so it can't bypass the approval queue to
create files) and `Engine.linkNotes()` (bidirectional manual wikilinking,
exposed as CLI `link`, `POST /api/link`, and a "⛓ link" picker in the
reader). Both apply immediately — they're edits to existing files, which is
exactly the two-tier model's immediate tier.

Also added: a functional Settings panel. Per-vault engine settings (provider,
ollamaHost, ollamaModel, claudeModel) live in `engine/src/core/settings.js`,
persisted as plain JSON at `<vault>/.mindlink/settings.json` — env vars
remain the launch-time defaults until the user changes something, and
`ANTHROPIC_API_KEY` deliberately stays in `.env` only, never in settings.json.
Exposed as `Engine.getSettings()`/`updateSettings()` (drops the cached
adapter, so the next AI call uses the new provider), CLI `config`, and
`GET/POST /api/settings`. `POST /api/vault` switches the running server to a
different existing vault folder live (the Engine instance is swapped; refuses
nonexistent paths — creating vaults stays a deliberate act via start.sh/init).
Theme (dark/light + four accent presets) is interface-local in localStorage,
not an engine setting, since it's per-screen not per-vault; dark stays the
default per plan Section 8.2. *(Correction, added 2026-07-08 while updating
this doc set: the code's actual default is now `light`/`ink`, not
`dark`/`teal` — see §7's open item. Left this sentence as originally
written rather than editing history; treat §7 as the current truth.)* All
verified headlessly: theme applies and
survives reload, provider save round-trips, vault switch re-renders the graph
from the new vault, bad vault path correctly refused.

## 4. Vault scope — resolved: filesystem-scale vaults are supported

The earlier open question ("the whole device is a vault") was settled by the
project owner's explicit direction: the vault root can now be any folder up
to filesystem scale, with a generated `index.md` in every non-empty folder
acting as that folder's navigation hub. Implemented as
`Engine.generateFolderIndexes()` (CLI `index-folders`,
`POST /api/index-folders`, Settings-panel button) — deterministic, no AI
call. The original safety concerns were addressed in the design rather than
ignored:

- **Two-tier rule intact**: first-time folder indexes are new files, so they
  queue for approval (batch-approve makes a 96-folder run one command);
  regenerating a LFE Mindlink-marked index is an edit to an existing file and
  applies immediately; an `index.md` without the
  `generator: mindlink-folder-index` marker is treated as hand-written and
  is never touched.
- **Walk safety**: `SKIP_DIRS` covers system dirs, dependency/build noise,
  and Windows-side junk; dot-directories are skipped; permission-denied dirs
  and vanishing files are tolerated, never fatal. Verified against the real
  home directory: 97 folders scanned in ~0.15s, correct skip of a chmod-000
  dir, of `node_modules`, and of the seed vault's hand-written master index.
- **Master index protected**: folder indexes are excluded from
  `Index/index.md` on approval, so scaffolding can't drown curated content.

What deliberately remains true: the engine still only reads/writes `.md`
files; `saveNote`/`editNote` still refuse nonexistent paths; nothing outside
the vault root is ever touched. Pointing the root at a big tree does mean
AI edits (tier 2, immediate) can reach any `.md` under it — that's inherent
to the request and was accepted by the owner.

## 5. What's been verified vs. not

**Verified** (actually exercised, not just read for correctness):
- Full CLI loop (`init`, `sync`, `add`, `approvals`, `approve`, `discard`,
  `edit`, `search`, `serve`) against the seed vault.
- HTTP bridge routes, including against the packaged pkg binary
  (`/api/health`, `/api/graph`, `/api/chat`).
- The interface in a real (headless) browser: button wiring, note opening,
  wikilink navigation, full-text search with highlighted snippets — using
  Playwright's cached Chromium headless shell
  (`~/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell`),
  driven either via raw CLI screenshot flags or the `playwright-core` npm
  package for scripted interaction (click/fill/console-error capture).
- `engine/scripts/package-engine.mjs` — successfully produced
  `src-tauri/binaries/mindlink-engine-x86_64-unknown-linux-gnu` and it runs.
  The build broke when the embeddings dependency landed (esbuild can't bundle
  onnxruntime/sharp `.node` addons); fixed by keeping `@xenova/transformers`
  external and loading it from real disk at runtime — see ARCHITECTURE.md §8.
  Re-verified end-to-end on this box: the packaged binary serves the API,
  drafts notes via the mock adapter, and computes real embeddings when
  `MINDLINK_TRANSFORMERS_DIR` (or a `node_modules/` beside the binary)
  provides the module; without it, it degrades to tag/keyword linking with a
  one-line warning.
- Phase 2/4 additions: `embed` (CLI + `/api/embed`), semantic-similarity
  scores actually appearing in proposed links (`mindlink add` against the
  seed vault surfaced `semantic similarity: 47%` alongside the existing
  keyword/tag reasons), `ingest` on both a single file and a folder
  (including a file with an unsupported extension correctly skipped, not
  crashing the batch), `approve-all`/`discard-all` and the equivalent
  `/api/approvals/batch` route, and the interface's ingest form + "select
  all" + batch approve/discard controls, via the same headless-Chromium
  method as the earlier UI fixes.

**Not verified** (this WSL2 box has no sudo, no Rust/cargo, no
webkit2gtk dev libs):
- `src-tauri/src/main.rs` has never actually compiled. It's been written and
  reviewed against Tauri 2 / tauri-plugin-shell 2 APIs but `npm run
  tauri:dev` / `tauri:build` need to be run on a real machine with the Rust
  toolchain to confirm.
- Live Claude API calls — no `ANTHROPIC_API_KEY` was ever present in this
  environment; only the Mock adapter has actually run end-to-end.
- Live Ollama calls — `OllamaAdapter` was only tested against a stubbed
  `/api/generate` response, never a running Ollama instance.
- `pdf-parse` v2 (pdfjs under the hood, pure JS) inside the pkg build — same
  category as the transformers.js caveat below, though lower-risk since
  there's no native addon. Works verified in normal `node` (real PDF
  extracted and queued; corrupt PDF correctly reported per-file).
- ~~`@xenova/transformers` inside the pkg build~~ — RESOLVED: it is now
  deliberately *outside* the build (external in esbuild, loaded from real
  disk at runtime via `require(esm)` since pkg has no dynamic-`import()`
  callback). Verified on linux-x64: the packaged binary computes real
  embeddings with the module directory present and degrades gracefully
  without it. What remains untested is only the Tauri packaging step of
  shipping that `node_modules/` as a bundled resource on Windows/macOS.

## 6. Recommended file arrangement for a clean handover

The repo works today, but a few things should change before handing it off
or pushing it anywhere:

1. ~~**Initialize the git repository.**~~ — DONE. The repo is now a git
   repository with a commit history on `master` (pushed to `origin`). Early
   work in this document predated that; it is no longer accurate to say
   "not a git repository yet." `vault/` is tracked as seed/test data. New
   changes (e.g. the link-group seam extraction, issue #2) land as normal
   commits.

2. ~~**Drop the `:Zone.Identifier` files.**~~ — DONE (2026-07-07). All 22 were
   pure Windows NTFS alternate-data-stream metadata (no project content),
   deleted with `find . -name '*:Zone.Identifier' -delete`.

3. ~~**Move `CLAUDE_CODE_PROMPT.md` into `docs/`.**~~ — DONE (2026-07-07),
   now `docs/CLAUDE_CODE_PROMPT.md` alongside `docs/plan.md`.

4. **Consider trimming `docs/plan.docx`** once `docs/plan.md` is confirmed
   to be the complete, current source of truth — keeping both invites drift
   if someone edits one and not the other. If the `.docx` is the original
   authored version and `.md` is a derived copy, say which one wins in a
   one-line comment at the top of `plan.md`.

5. **`vault/.mindlink/index.sqlite*`** is already correctly gitignored — good,
   no action needed, just confirming it won't get swept into a `git add -A`
   by accident later.

6. Nothing else needs to move. The `engine/` / `interface/` / `src-tauri/`
   / `vault/` / `docs/` split matches `plan.md` and there's no duplicated
   logic to consolidate.

## 7. Update — 2026-07-08: folder filtering & hiding

Added on top of the phase-complete build in a follow-up session, requested
as "add a filter that hides some folders and filters work by tag/folder, and
any other way to filter possible." Scoped via an interview (the `/grill-me`
skill) before building — the design tree and every resolved decision live in
that session's transcript; this is the settled outcome, not the negotiation.

**Two independent mechanisms, not one feature:**

1. **Hidden folders** — a persisted "never show this folder" list, full
   suppression (explorer, search, graph, AI context), recursive, gated by
   the *same* topbar reveal toggle hidden-trait link groups already used.
   Two lists combine: vault-level (`hiddenFolders` in
   `.mindlink/settings.json`, shared) union a browser-local list
   (`vm-hidden-folders-local`, purely additive, never synced). Set via
   right-click → "Hide this folder" in the explorer tree, or the Settings
   panel's "hidden folders" section (which is also the only way to un-hide,
   since a hidden folder disappears from the tree).
2. **Unified active filter** — folder (any depth, recursive subtree match),
   tag, and link-group, single-select per dimension today but modeled as
   arrays internally so multi-select is a small follow-up, not a rewrite.
   One shared state (`state.filter` in `interface/index.html`) now drives
   the explorer, search, *and* the 3D graph (previously three independent,
   occasionally-disagreeing filters: `activeTagFilter`, `cloud.sectionFilter`
   which only handled top-level folders, and no filter at all in search).
   Session-only, resets on reload — deliberately not persisted, unlike the
   hidden-folders list.

A third, related capability rode along because the hidden-folder feature
needed it to be coherent: **revealing system folders**. Dot-folders (and,
on Windows, real attribute-hidden folders — checked via `dir /a:h`, since
Windows hidden-ness isn't the dot-prefix convention) were previously
invisible to *every* vault walk, hardcoded, with no way back in. `vault.js`'s
`SKIP_DIRS` split into `HARD_SKIP_DIRS` (`.git`, `node_modules`, OS junk —
never indexable, not even via reveal) and a revealable tier (everything
else dot-prefixed); `scanHiddenCandidates()` is a new, explicit, opt-in scan
(never run on the normal indexing path) that finds candidates for the
Settings panel's "Scan for hidden folders" picker. Revealing a folder adds
it to `revealedFolders` (settings.json) and re-syncs immediately, so its
notes become live like any other folder.

**Backend** (`engine/src/core/`): `vault.js` (tiered skip dirs, `revealed`
param threaded through `listFolders`/`listAllFolders`/`listMarkdownFiles`/
`listFolderEntries`, `scanHiddenCandidates`), `settings.js` (new
`ARRAY_SETTING_KEYS`, separate from the string `SETTING_KEYS` the CLI's
`config` command sets), `engine.js` (`setHiddenFolders`/
`setRevealedFolders`/`listHiddenCandidates`, `getGraph()` now also returns
`folders`/`hiddenFolders`/`revealedFolders`, `#aiVisibleNotes` now also
excludes vault-level-hidden folders so the AI genuinely never sees them —
browser-local hides can't be enforced server-side, that's an inherent,
accepted consequence of them being local-only). Three new routes in
`server.js`: `POST /api/folders/hidden`, `POST /api/folders/revealed`,
`GET /api/folders/hidden-candidates` — see `docs/API.md`.

**Frontend** (`interface/index.html`, still the single-file vanilla-JS
build, no new dependencies): unified `state.filter`, a minimal
from-scratch context-menu component (right-click on a folder row), a new
group chip row next to the existing tag chips, a dismissible filter-bar
above the explorer tree, and two new Settings-panel sections ("hidden
folders", "system / hidden folders").

**Verification:** backend endpoints curl-tested directly (hide, reveal,
scan, persistence round-trip through `.mindlink/settings.json`) against a
throwaway test vault (not the real `./vault`), then the full UI flow driven
with Playwright against the project's already-cached Chromium build
(`~/.cache/ms-playwright/chromium-1223`) — right-click menu, filter-to-folder,
clear filter, hide, reveal-via-topbar-toggle, Settings panel un-hide, scan,
reveal-a-dot-folder-and-see-it-indexed. **The Playwright run caught a real
bug**: the context menu's outside-click-to-dismiss handler fired on *any*
`mousedown`, including on its own buttons, closing the menu before the
button's `click` handler could run — every context-menu action was silently
swallowed. Fixed (the dismiss handler now ignores mousedowns that target
something inside the menu) and re-verified end to end.

**Open item surfaced while updating this doc set, not caused by today's
work:** `plan.md` §8.2 specifies a dark-background/teal-accent default
theme; the actual code default (`interface/index.html`'s `theme` object) is
`light`/`ink`. Documented as the real current behavior in `DATA.md` §7
rather than silently changed either direction — worth a decision from the
project owner (intentional pivot from the plan, or an unnoticed drift).

## 8. Quick orientation for a new session

- Read `docs/plan.md` first (source of truth), then this file, then
  `README.md` for exact run commands. Full reference docs now exist:
  `docs/ARCHITECTURE.md` (components/data flow), `docs/API.md` (every HTTP
  route), `docs/CLI.md` (every command), `docs/DATA.md` (on-disk formats),
  indexed in `docs/README.md`.
- The one rule that must never be silently changed: new file → approval
  queue; edit to existing file → applied immediately. It shows up in
  `engine.js` as `addNote`/`approve`/`discard` vs. `editNote`.
- If asked to change scope, storage format, schema, or library choices
  beyond what `plan.md` documents: ask first, don't quietly deviate — that
  was an explicit, repeated instruction from the project owner.
