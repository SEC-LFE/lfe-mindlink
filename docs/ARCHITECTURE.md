# LFE Mindlink — Architecture

How the system is put together and why. The design rationale and original
scope live in `plan.md`; current build status lives in `HANDOVER.md`. This
document describes what actually runs.

## 1. The one-paragraph version

LFE Mindlink is an AI-assisted manager for an Obsidian vault: plain `.md` files
with YAML frontmatter and `[[wikilinks]]`, readable in Obsidian at any time.
A single `Engine` class holds every operation; a CLI and a local HTTP bridge
are thin wrappers around it, and a static HTML interface (optionally packaged
in a Tauri desktop shell) talks to the bridge. SQLite is only a cache — files
on disk always win. New files never appear without explicit approval; edits
to existing files apply immediately. That last sentence is the load-bearing
rule of the whole system.

## 2. Components

```
┌──────────────┐     ┌──────────────────────┐
│  CLI          │     │ interface/index.html  │  (browser tab, or inside
│  src/cli.js   │     │ graph · chat · panels │   the Tauri webview)
└──────┬───────┘     └──────────┬───────────┘
       │ direct calls           │ HTTP (localhost only)
       │              ┌─────────▼───────────┐
       │              │ HTTP bridge          │
       │              │ src/server.js :7440  │
       │              └─────────┬───────────┘
       │                        │ direct calls
┌──────▼────────────────────────▼───────────┐
│ Engine  (src/core/engine.js)               │
│  sync · addNote · ingest · approve/discard │
│  editNote · saveNote · linkNotes · search  │
│  chat · getGraph · settings · embeddings   │
└───┬───────────┬───────────┬───────────────┘
    │           │           │
┌───▼────┐ ┌────▼─────┐ ┌───▼──────────────┐
│ vault/  │ │ SQLite    │ │ AIAdapter        │
│ .md     │ │ index     │ │ claude | ollama  │
│ files   │ │ (cache)   │ │ | mock           │
└─────────┘ └───────────┘ └──────────────────┘
```

| Piece | File(s) | Role |
|---|---|---|
| Engine | `engine/src/core/engine.js` | The single call surface: both interfaces call its methods and neither duplicates business logic. It is a **facade** — orchestration lives here, but the policies are owned by the sub-controllers it delegates to (Settings, Indexer, Groups, ApprovalQueue, Ingest, FolderIndexer, NoteEdit, Query — see the depth audit). |
| Vault helpers | `engine/src/core/vault.js` | File-level primitives: list/parse notes, frontmatter, wikilink extraction/resolution, slugify, safe writes. |
| Linker | `engine/src/core/linker.js` | Scores candidate links for a draft (see §5). |
| Embeddings | `engine/src/core/embeddings.js` | Local semantic vectors via transformers.js; pack/unpack for SQLite BLOBs. |
| Prompts | `engine/src/core/prompts.js` | Provider-neutral prompt templates (draft, edit, ingest-summarize, chat-intent routing). |
| Settings | `engine/src/core/settings.js` | Per-vault runtime settings, JSON file in `.mindlink/`. |
| NoteEdit | `engine/src/core/noteEdit.js` | All mutations of an EXISTING note: `editNote` (AI-consent gate), `saveNote`, `setTags`, `autolinkNote`. Frontmatter edits share the `setFrontmatterField` + re-sync sequence with `Groups.setGroup` (issue #15). |
| Query | `engine/src/core/query.js` | Read-model assembly: `search` (full-text scoring + hidden-group/folder filtering) and `getGraph` (notes/links/pending/folders). Delegated from Engine (issue #17). |
| AI adapters | `engine/src/ai/` | `AIAdapter` base + Claude, Ollama, Mock implementations behind one `generate(prompt)` interface; picked by a factory. |
| DB | `engine/db/schema.sql`, `engine/db/index.js` | SQLite open/init + in-place migration for older databases. |
| CLI | `engine/src/cli.js` | Commander commands, one thin action per Engine method. See `CLI.md`. |
| HTTP bridge | `engine/src/server.js` | `node:http` JSON API on `127.0.0.1:7440`, plus static serving of `interface/` for browser dev. See `API.md`. |
| Sidecar entry | `engine/src/sidecar.js` | Entrypoint for the packaged binary only (clean esbuild entry, creates the vault dir if missing, handles SIGINT/SIGTERM). |
| Interface | `interface/index.html` | Single self-contained file: force-directed graph, chat, notes list, full-text search, note reader/editor, approvals with batch review, settings. |
| UI module | `interface/mindlink-ui.js` | Plain `<script>` IIFE exposing `window.MindlinkUI` (force layout, `mdToHtml`, `resolveWikilink`, `noteLabel`, `hiddenGroupSet`, `isUnderHiddenFolder`, `applyVisibility`). Single-sourced 2D/3D graph layout + markdown/wikilink/visibility for `index.html` and `classic.html` (issue #9). |
| Desktop shell | `src-tauri/` | Tauri 2 app that spawns the packaged engine as a sidecar and loads the interface in the native webview. |
| Launcher | `start.sh` | One-shot dev launcher: install deps → init vault → serve → open browser. |

## 3. Core principles

**Files are the source of truth.** The SQLite index at
`<vault>/.mindlink/index.sqlite` only mirrors the `.md` files so the linker
and graph can query without re-reading everything. `Engine.sync()` reconciles
index → files (files win, stale rows deleted, links rebuilt from actual
`[[wikilinks]]` in content) and runs automatically before every read or
AI operation. You can edit files in Obsidian, or delete the entire
`.mindlink/` folder, and nothing is lost.

**Two-tier approval (plan §4.3 — non-negotiable).**
- Creating a **new** `.md` file → drafted, linked, and held in the
  `approval_queue` table. Nothing touches disk until `approve()`. This covers
  chat requests, CLI `add`, and every ingested external file.
- Editing an **existing** file → applies immediately, no queue. This covers
  AI edits (`editNote`), manual saves from the interface (`saveNote`), and
  manual linking (`linkNotes`). `saveNote` refuses paths that don't already
  exist, so the manual editor cannot be used to sneak new files past the queue.

**Provider-agnostic AI.** The engine only ever sees
`adapter.generate(prompt) → { content }`. Which adapter that is
comes from per-vault settings (falling back to `MINDLINK_PROVIDER`):
`claude` (Anthropic SDK, key from `.env`), `ollama` (local REST), or `mock`
(deterministic offline stub used by the whole test suite). Switching provider
is a settings change, not a code change, and takes effect on the next AI call.

**Local only.** The bridge binds to `127.0.0.1`, has no auth, and CORS is
wide open — deliberate for a single-user personal tool where the only client
is the local interface. Do not expose the port.

## 4. Data flow: adding a note (the core loop)

1. User describes a concept — in chat (`POST /api/chat`, intent-routed) or
   directly (`mindlink add` / `POST /api/add`).
2. `Engine.addNote()`: `sync()` first, then `ensureEmbeddings()` (see §5),
   then the adapter drafts a full Markdown note from `draftNotePrompt` —
   frontmatter (title/tags/created/folder) + structured body, explicitly *no*
   wikilinks (linking is the engine's job, not the model's).
3. The draft is parsed; the transport-only `folder:` key picks the directory;
   the path is slugified and deduped against both disk and pending queue.
4. `proposeLinks()` scores every active note against the draft (§5).
5. Draft + proposed links land in `approval_queue`. **Nothing is written.**
6. On `approve()`: the file is written with a `## Related` wikilink section,
   the index is updated, reciprocal backlinks are appended to each linked
   note's `Related:` line, and the note is added under the matching heading
   of the master index (`Index/index.md`).
7. Obsidian sees a normal new file with normal links. No import step.

Ingestion (Phase 4) is the same pipeline with a different first step: an
external `.txt`/`.md` file is summarized into a proper note via
`ingestNotePrompt` (with a `source:` frontmatter key), then joins the queue
exactly like any other draft. Batch review (`approveMany`/`discardMany`)
exists because imports arrive in volume.

Folder indexing (`generateFolderIndexes()`) extends the vault to filesystem
scale: every non-empty folder gets an `index.md` hub (subfolder links, note
wikilinks, file listings) so a root as large as a home directory reads as one
navigable graph. It's deterministic — no AI call — and still splits along
the two-tier line: first-time indexes queue for approval, regeneration of
LFE Mindlink-marked ones (frontmatter `generator: mindlink-folder-index`)
applies immediately, unmarked/hand-written index files are never touched.
Walks at this scale are guarded by `SKIP_DIRS` (system dirs, dependency and
build noise, dot-directories) and are permission-tolerant end to end.
Folder indexes are excluded from the master index on approval.

## 5. Linking: how scores are computed

`proposeLinks(db, draft)` in `linker.js`, tuned iteratively per plan §7:

| Signal | Score |
|---|---|
| shared tag | +3 each |
| existing note's title appears verbatim in the draft | +3 |
| keyword overlap (draft text ↔ note title+tags, stopworded) | +1 each |
| cosine similarity of embeddings, if ≥ 0.35 | + up to 10 (similarity × 10) |

Top 5 candidates with score ≥ 2 are proposed. The semantic signal is blended
with — not a replacement for — the exact-match signals: shared tags and title
mentions are cheap, precise evidence worth keeping.

Link placement is Wikipedia-style (`inlineLinkBody`/`buildLinkTerms` in
`linker.js`): on approve, the first mention of any known note's title or
name in the draft body becomes an inline `[[path|matched text]]` link — one
per target, case preserved via the alias, never inside code/headings/existing
links, targets already linked are skipped, and the generic terms
"index"/"readme" are excluded. Only proposed links that never appear in the
text fall back to the `## Related` section. The same operation is available
for existing notes as `Engine.autolinkNote()` (CLI `autolink`,
`POST /api/autolink`, ⚡ auto-link in the reader) — idempotent, and it
preserves the file's frontmatter verbatim.

Embeddings are computed locally by `Xenova/all-MiniLM-L6-v2` via
`@xenova/transformers` (~90MB downloaded on first use, then fully offline —
independent of which chat provider is configured). Vectors are cached in the
`notes.embedding` BLOB column, keyed by `notes.content_hash` (sha1 of file
content), so only changed notes are re-embedded. `ensureEmbeddings()` runs
inside `addNote`/`editNote`/`ingestFile` and can be run in bulk via
`mindlink embed` / `POST /api/embed`.

## 6. Chat routing

`Engine.chat(message)` sends the message plus the current note list through
`chatIntentPrompt`, which asks the model for minified JSON:
`{"action":"add",...}`, `{"action":"edit",...}`, or `{"action":"chat",...}`.
The router **only classifies** — the actual work is then done by the same
`addNote()`/`editNote()` the CLI uses. If the model returns unparseable
output, it's treated as a plain reply rather than an error.

## 7. Settings

Two kinds, deliberately separate:

- **Per-vault engine settings** (`provider`, `ollamaHost`, `ollamaModel`,
  `claudeModel`) → `<vault>/.mindlink/settings.json`, managed by
  `Engine.getSettings()/updateSettings()`. Env vars are the launch-time
  defaults until the user changes something. Updating drops the cached
  adapter so the next AI call uses the new configuration. Secrets
  (`ANTHROPIC_API_KEY`) stay in `.env`, never in settings.json.
- **Interface preferences** (theme dark/light, accent color) → browser
  `localStorage`. Per-screen, not per-vault, and functional even with the
  engine offline.

The running server can also be repointed at a different vault
(`POST /api/vault`): the Engine instance is swapped live; the target must
already exist — creating a vault stays a deliberate act (`start.sh <path>` /
`init`), never a typo's side effect.

## 8. Packaging (desktop app)

esbuild bundles `sidecar.js` → CJS, then `@yao-pkg/pkg` produces a single
executable in `src-tauri/binaries/` (script: `engine/scripts/package-engine.mjs`).
Two files must ship alongside the binary because they can't be embedded:
`better_sqlite3.node` (native addon; the Tauri shell passes its resource path
via `MINDLINK_SQLITE_NATIVE`) and `schema.sql`. The Tauri shell
(`src-tauri/src/main.rs`) spawns the sidecar with the vault path, forwards
its stdout/stderr, and kills it on app exit. The webview gets **no** shell or
filesystem permissions (`capabilities/default.json` is `core:default` only) —
the UI's only power is HTTP to localhost.

`@xenova/transformers` is deliberately **external** to the bundle (its
onnxruntime/sharp native addons can't be bundled by esbuild or snapshotted by
pkg — this broke the build entirely once embeddings landed). At runtime,
`embeddings.js` loads it lazily from real disk: a `node_modules/` directory
next to the executable, or wherever `MINDLINK_TRANSFORMERS_DIR` points
(pkg's runtime has no dynamic-`import()` callback, so inside the binary the
module is loaded via Node ≥22.12's `require(esm)` through a real-disk path,
which pkg passes through). Verified working on linux-x64: the packaged binary
computes real vectors when the module directory is present. Without it the
engine still runs — `embed()` returns null, `ensureEmbeddings` reports
`unavailable: true`, and the linker falls back to tag/keyword scoring. To
ship embeddings with the desktop app, copy `@xenova/transformers` **and its
dependency tree** (onnxruntime-node etc.) into a `node_modules/` beside the
sidecar binary.
## 9. Testing approach

The engine has a discoverable test suite (`*.test.js` files under
`engine/src/core/`, run by Node's built-in runner). Run it from the repo root
with `npm --workspace engine run test` (equivalent to
`node --test src/**/*.test.js` from the `engine/` dir). The suite covers
reconcile, link-group directionality, `approve()` end-to-end,
`setTags`/`setGroup` frontmatter round-trips, and the `search`/`getGraph`
shapes. It uses `MINDLINK_PROVIDER=mock` (the deterministic stub keeps AI-path
behavior reproducible) — no network required.

Beyond the unit suite, verification has been done end-to-end with the mock
provider: CLI commands against the seed vault, HTTP routes via curl, and the
interface via scripted headless Chromium (playwright-core driving Playwright's
cached `chrome-headless-shell`, asserting DOM state and capturing console
errors). The `Engine` constructor accepts an injected adapter, which is how
the suite keeps AI-path tests deterministic without a real provider.
