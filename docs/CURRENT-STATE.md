---
title: Current State
tags:
  - reference
created: '2026-07-18'
---

# Current State

A consolidated, code-grounded snapshot of what LFE Mindlink is, what it produces,
and how the linking/link loop works top to bottom. This document exists so the
understanding survives the session next to the other docs (`ARCHITECTURE.md`,
`HANDOVER.md`, `API.md`, `DATA.md`). Every load-bearing claim carries a
`file:line` citation so it stays verifiable against source.

## Overview

LFE Mindlink (formerly "Vaultmind") is a **local-first, single-user,
AI-assisted self-linking knowledge vault** built on Obsidian-compatible plain
`.md` files (YAML frontmatter + `[[wikilinks]]`). One technically fluent owner
drafts notes via AI, auto-links them, ingests external files, and reviews
AI-proposed changes through a **two-tier approval queue** (new `.md` files
queue for approval; edits to existing files apply immediately)
(`project-understanding.md` §1).

**Three layers:**

| Layer | Path | Role |
|---|---|---|
| **Engine** | `engine/` (Node.js) | Core logic: AI adapter, linker, SQLite index, CLI, HTTP bridge (`:7440`) |
| **Interface** | `interface/` (HTML/CSS/JS) | Standalone web UI (graph + chat), loaded by Tauri |
| **Shell** | `src-tauri/` (Rust/Tauri) | Desktop shell; spawns the engine as a sidecar, hosts HTML in a webview |

**Critical wiring fact (verified):** there is **NO Tauri IPC/invoke path**. The
UI talks to the engine purely via `fetch()` against the HTTP API
(`engine/src/server.js`, default `http://127.0.0.1:7440`). `src-tauri/src/main.rs`
only spawns the engine sidecar (`.sidecar("mindlink-engine")`) and forwards its
stdout/stderr prefixed `[engine]`; it has zero command handlers
(`project-understanding.md` §2).

**Two-tier approval model (non-negotiable):**

- Creating a **new** `.md` file → drafted, linked, held in the `approval_queue`
  table. Nothing touches disk until `approve()` (`project-understanding.md` §3-D).
- Editing an **existing** file → applies immediately (`noteEdit.editNote`,
  `saveNote`, `setTags`, `autolinkNote`, `groupsController.setGroup`)
  (`project-understanding.md` §3-D).

**Core value:** the vault grows and stays densely, correctly linked with minimal
manual effort. Files are always the source of truth; the SQLite index is only a
cache. Every AI disk action is inspectable in the queue/chat log
(`project-understanding.md` §1).

## What the project produces

**On disk (the real output):**

- Approved `.md` notes with a `## Related` wikilink section + reciprocal
  backlinks written into each linked target's file + a master-index entry
  (`project-understanding.md` §5-1; `approvalQueue.js:78-141`).
- Inline `[[wikilinks]]` placed Wikipedia-style in note bodies (first mention of
  a known note becomes a `[[link]]`) (`linker.js:47-86`).
- Generated `index.md` folder hubs (`Index/index.md` master + per-folder)
  (`project-understanding.md` §5-1).
- `linkmap.md` rules — a deterministic, no-AI auto-link ruleset applied on every
  sync (`linker.js:99-112`; `indexer.js:148-194`).
- The SQLite cache (`index.sqlite` + embedding BLOBs) — a mirror, never the
  source of truth (`reconcile-deep-dive.md` §4).

**User-visible UI output:**

- A 3D "cloud" (default, hand-rolled `<canvas>` renderer, zero libraries) and a
  "workbench" (explorer sidebar + graph/reader/settings center stage), one
  keystroke apart (`w` toggles) (`project-understanding.md` §4).
- Floating controls for search / approvals / chat; pending drafts = dashed amber
  dots (`project-understanding.md` §4).

**Packaged deliverable:** a Tauri desktop installer (`.msi/.nsis` Win,
`.AppImage/.deb` Linux). The engine is packaged as a single executable via
`@yao-pkg/pkg` and sidecar-spawned by Rust; `better_sqlite3.node` and
`schema.sql` ship alongside (`project-understanding.md` §5-3; `ARCHITECTURE.md`
§8).

## Linking subsystem

The linker does **two distinct jobs**, both deterministic (no AI adapter
touched), plus a third policy layer that gates *whether* a link is *allowed*
(`linker-deep-dive.md` §1):

1. **Auto-linking text** — `inlineLinkBody`, `buildLinkTerms`, `parseLinkmap`,
   `filterLinkableTerms` turn plain mentions into `[[wikilinks]]`.
2. **Link *suggestion* scoring** — `proposeLinks` (+ `embed`/`cosineSimilarity`
   from `embeddings.js`) ranks existing notes a draft should link to.
3. **Link-group policy** — `groups.js` `canLink` + traits (`ai-restricted`,
   `hidden`) (`linker-deep-dive.md` §1).

### Scoring weights (`proposeLinks`, `linker.js:186-216`)

Called as `proposeLinks(db, draft, { excludePath, max=5, minScore=2, config,
sourceGroup })`; returns `[{ path, title, score, reasons }]` sorted desc, sliced
to `max`.

| Signal | Weight | Condition |
|---|---|---|
| Shared tags | `+3` **per shared tag** | `noteTags.filter(t => draftTags.has(t))` |
| Title mention | `+3` | `note.title.length > 3 && draftText.includes(note.title.toLowerCase())` |
| Keyword overlap | `+1` **per overlapping token** | tokenized `{title + tags}` ∩ tokenized `{draft.title + draft.content}` |
| Semantic similarity | `round(similarity * 10)` (e.g. 0.62 → +6) | only if `similarity >= MIN_SIMILARITY (0.35)` |

- `MIN_SIMILARITY = 0.35` (`linker.js:23`) — below it, semantic contributes
  **nothing**.
- `draftText = `${draft.title}\n${draft.content}`.toLowerCase()`
  (`linker.js:176`).
- A candidate is dropped if: `note.path === excludePath`,
  `!isWikilinkable(note.path)`, or the link-group rule forbids it
  (`linkGroupAllows`).
- Final gate: `score >= minScore` (default 2) → included
  (`linker-deep-dive.md` §2).

### `inlineLinkBody` — Wikipedia-style linker (`linker.js:47-86`)

`inlineLinkBody(body, terms, { selfPath, skipTargets })` → `{ body, linked:
[{term, path}] }`. Behavior:

- Splits body into lines; tracks `inCode` (toggles on ` ``` `).
- **Skips** (never links inside): fenced code blocks, headings (`/^\s*#/`),
  `Related:` lines, link-list items (`/^\s*-\s*\[\[/`).
- For each term (caller must sort **longest-first**), scans the line for the
  first word-boundary match `(?<![\w-])(term)(?![\w-])` (case-insensitive).
- **One link per target note**, first mention wins (`usedTargets` set). Never
  self-links. Resplits the line each iteration so freshly inserted `[[links]]`
  are protected from shorter terms matching inside them.
- Result: `[[target-without-.md|matched text]]` — display text preserved via
  alias (`linker-deep-dive.md` §3).

### `canLink` — directional / asymmetric group policy (`groups.js:117-119`)

```js
export function canLink(config, src, dst) {
  if (src === dst) return true;                 // within a group, always
  const rule = config.rules.get(src);
  if (rule) return rule.has("*") || rule.has(dst);
  return false;                                 // no rule → only self + public (implicit)
}
```

**Directional & asymmetric** (proven by `engine.acceptance.test.js:65-74`):

- `canLink(cfg,"private","public") === true` (rule `private -> public`)
- `canLink(cfg,"public","private") === false` (no reverse rule)
- `canLink(cfg,"public","public") === true`

A group with **no rule line** may link only to itself and `public`. `*` means
everything. Traits: `ai-restricted` (never enters AI prompts without consent),
`hidden` (implies private + invisible in UI behind session reveal).
`DEFAULT_GROUP = "public"` (`linker-deep-dive.md` §6).

### Embedding seam (`embeddings.js`)

`embed(text)` → `Float32Array|null`. Loads `Xenova/all-MiniLM-L6-v2` via
transformers.js; first call downloads ~90MB, then fully offline. Returns `null`
if the stack isn't available (packaged sidecar keeps transformers external) —
the linker then **falls back to tag/keyword scoring cleanly, no throw**
(`linker-deep-dive.md` §7). `cosineSimilarity(a,b)` is a normalized dot product.
Embeddings are paid **only** by async paths needing semantic scoring
(`addNote`, `editNote` → `ensureEmbeddings()`); `sync()` stays sync/cheap
(`linker-deep-dive.md` §7).

## Disk materialization: approve() + applyLinkmap()

The **disk-materialization** half of linking: how a queued draft (or linkmap
rule) becomes real `[[wikilinks]]` + backlinks + index rows on disk
(`approve-linkmap-disk-dive.md` §1).

### `approve(id)` — the two-tier write (`approvalQueue.js:78-141`)

**Guard rails (78-81):** row must exist and be `pending`; otherwise throws.
Queue is the source of truth until written.

**Step A — realize inline links (83-108):**

- Parse draft frontmatter+body via `gray-matter` (86).
- Resolve draft's group via `resolveGroup(cfg, proposed_path, fm.group)` →
  `draftGroup` (92). Group drives which targets are *allowed*.
- `linkTargets` = proposed links that (a) exist on disk and (b) pass
  `linkGroupAllows(cfg, draftGroup, p, pathGroups)` (95-97).
- `skipTargets` = wikilinks already in the body (98-100).
- `terms` = `filterLinkableTerms(buildLinkTerms(notes, {excludePaths:
  [MASTER_INDEX]}), draftGroup, …)` (101).
- `inlineLinkBody(draftBody, terms, {selfPath, skipTargets})` → `linkedBody` +
  `linked` (102). First-mention `[[target|term]]` inserted.
- `relatedOnly` = proposed targets **not** inlined → fall back to the
  `## Related` section (106-108).
- `writeNoteFile` persists the combined content (109).

**Step B — DB + reciprocal backlinks, in one transaction (111-134):**

- Insert the note row (`status='active'`, `grp=draftGroup`) → `noteId`
  (112-114).
- `indexer.setTags(noteId, proposed_tags)` (115).
- For each `linkTarget` (118-132):
  - Forward edge: `INSERT OR IGNORE links (noteId → targetId)` (121-123).
  - **Reciprocal edge + file backlink ONLY if `canLink(targetGroup,
    draftGroup)`** (126) — the target's group must permit a link back. If not,
    the forward link still exists in the DB but **no backlink is written to the
    target file** (asymmetric linking honored on disk).
  - `appendBacklink(target, proposed_path)` writes the backlink into the
    *target's* file (130).

**Step C — master index (136-140):**

- Skip if the approved file is a folder index (would drown the curated master
  index) (137-138).
- `addToMasterIndex(proposed_path)` appends a `- [[path]]` bullet (139).
- Returns `{ path, title, links: linkTargets }` (140).

**Atomicity note:** the file write (109) happens *before* the DB transaction
(111). A crash between them leaves a written file with no DB row — but the next
`sync()` re-reconciles from disk ("files win"), so it self-heals
(`approve-linkmap-disk-dive.md` §2).

### `appendBacklink` — idempotent file backlink (`vault.js:420-430`)

```js
export function appendBacklink(vaultPath, targetRel, newNoteRelPath) {
  const link = `[[${pathToWikilink(newNoteRelPath)}]]`;
  const raw = readFileRaw(vaultPath, targetRel);
  if (raw.includes(link)) return { changed: false };       // already there → no-op
  const lines = raw.trimEnd().split("\n");
  const relatedIdx = lines.findLastIndex((l) => l.startsWith("Related:"));
  if (relatedIdx >= 0) lines[relatedIdx] += `, ${link}`;     // append to existing Related: line
  else lines.push("", `Related: ${link}`);                  // else create one
  writeNoteFile(vaultPath, targetRel, lines.join("\n"));
  return { changed: true };
}
```

Idempotent: if the link string already appears anywhere in the target file,
returns unchanged — safe to call repeatedly (`approve-linkmap-disk-dive.md` §3).

### `#applyLinkmap` — deterministic links on every sync (`indexer.js:148-194`)

Called from `sync()`. For `linkmap.md`:

- No file / no entries → `{changed:0, entries:0}` early return (150-152).
- Build terms from `parseLinkmap` entries, resolving each target via
  `resolveWikilink`; skip unresolvable / non-wikilinkable / <2-char / duplicate
  terms (158-165). Sort longest-first (166).
- For **every** note (except `linkmap.md`, `Index/index.md` master, `groups.md`)
  (175):
  - `skipTargets` = wikilinks already present → no double-link (183-185).
  - `eligible` = `filterLinkableTerms(terms, note.group, pathGroups, cfg)` —
    **link-group rules apply to linkmap too** (186).
  - `inlineLinkBody(body, eligible, {selfPath, skipTargets})` (187).
  - `if (linked.length) writeNoteFile(...)` and `changed++` (188-190).
    **Idempotent in the large:** a note already linking all its targets produces
    `linked.length === 0`, so nothing is rewritten — steady state is a no-op.

**Key difference vs `approve`:** linkmap writes **no DB links, no backlinks, no
master-index entry** — it only edits note *bodies* inline. DB edges for
linkmap-created links are picked up later by `#reconcile` (indexer.js:135-143),
which re-extracts `[[wikilinks]]` from files and rebuilds the `links` table. So
linkmap → file, reconcile → DB. That's why linkmap is safe to run on every sync
(`approve-linkmap-disk-dive.md` §5).

## Index reconcile: sync() / #reconcile()

The **read-side reconcile** that turns the vault's real `.md` files into the
SQLite cache — the counterpart to the write-side `approve()` / `applyLinkmap()`
(`reconcile-deep-dive.md` intro).

### `sync()` (indexer.js:77-82)

Runs `#reconcile()`, then `#applyLinkmap()`. **If linkmap rewrote any note
(`changed > 0`), it re-runs `#reconcile()`** so the freshly inlined `[[links]]`
are captured as DB edges. Returns `{ notes, links, removed, linkmap: changed }`
(`reconcile-deep-dive.md` §1).

### `#reconcile()` — files win (indexer.js:84-147)

**Phase 1 — walk + parse (89-96):** for each markdown file (respecting
`revealedFolders`; `HARD_SKIP_DIRS` always skipped), parse and collect; an
unreadable/vanished file is caught and skipped, not fatal
(`reconcile-deep-dive.md` §2).

**Phase 2 — DB transaction (98-145), atomic:**

1. **Removal (99-107):** every `notes` row whose `path` is not in `onDisk` is
   `DELETE`d (`removed++`). This is the "files win" deletion half — delete a
   `.md` on disk, it disappears from the index next sync.
2. **Upsert notes (109-124):** `grp = resolveGroup(groupsCfg, note.path,
   note.fmGroup)` (frontmatter `group:` → folder default → `public`). Existing
   row → `UPDATE` (preserves `id`, `created_at`, `embedding`); new row →
   `INSERT` (`created_at` from frontmatter/file birthtime). `setTags` after each
   upsert.
3. **Edges rebuilt from scratch (126-143):** `DELETE FROM links` (full wipe),
   then for every note's `extractWikilinks(content)`, resolve each target via
   `resolveWikilink`; if resolvable and not self → `INSERT OR IGNORE links
   (source→target)`. **Edges are derived purely from `[[wikilinks]]` in file
   bodies — never from the approval queue or AI suggestions.** This is the
   canonical source of graph edges (`reconcile-deep-dive.md` §2).

### Schema the reconcile reads/writes (`db/schema.sql`)

| Table | Role in reconcile |
|---|---|
| `notes` | upserted per file; `embedding`/`content_hash` preserved on UPDATE |
| `tags` / `note_tags` | global dedupe of tag names; join replaced per note |
| `links` | **fully rebuilt** from `[[wikilinks]]` each reconcile |
| `approval_queue` | NOT touched by reconcile (queue is separate; `approve()` reads it) |

`status` on `notes` is always set to `'active'` by reconcile — the
`pending_approval`/`discarded` states live in `approval_queue`, not `notes`.
The DB is explicitly "a cache/index, never the source of truth"
(`reconcile-deep-dive.md` §4).

### The "files win" invariant, end to end

| Disk change | Effect at next `sync()` |
|---|---|
| New `.md` added (Obsidian, ingest, or `approve()`) | parsed → `INSERT` note + edges from its `[[links]]` |
| `.md` edited externally | `UPDATE` title/updated/grp + tags; edges rebuilt |
| `.md` deleted | `DELETE` note row + cascade `links`/`note_tags` |
| `[[link]]` added/removed in body | edges rebuilt from scratch on next reconcile |
| `linkmap.md` rule added | `#applyLinkmap` inlines link → if changed, re-reconcile captures the edge |

Because `approve()` writes the file *then* the next `sync()` reconciles it, and
because a crash between file-write and DB-tx self-heals via reconcile, the index
can never be the long-term source of truth — it's always reconstructed from disk
(`reconcile-deep-dive.md` §6).

## The complete linking loop

All three dives together (`reconcile-deep-dive.md` §9):

1. **Write side** — `approve()` realizes inline `[[links]]` + `## Related`,
   writes the file, inserts DB note+forward edge, conditionally backlinks target
   files (`canLink` gated at `approvalQueue.js:126`).
2. **Deterministic side** — `#applyLinkmap()` inlines `linkmap.md` rules into
   note bodies on every sync (`indexer.js:148-194`).
3. **Read/index side** — `#reconcile()` rebuilds `notes`/`tags` (upsert, files
   win) and **fully rebuilds `links` from `[[wikilinks]]` in files**
   (`indexer.js:84-147`), then re-reconciles if linkmap changed (`indexer.js:77-82`).

**Net invariant:** the `links` table is always a faithful reflection of what is
literally written in the `.md` files — the single source of graph truth.

## Verification & test-coverage gaps

**Verified behaviors (this session's four dives):**

- `canLink` directionality + asymmetry (`engine.acceptance.test.js:65-74`).
- `inlineLinkBody` runs in the approve pipeline — file contains `[[…]]` or
  `## Related` (`engine.acceptance.test.js:82-85`; `__issue8_test.test.js:104-131`).
- `sync()` adds new files and drops deleted ones (`engine.acceptance.test.js`);
  `getGraph`/`search` shape stability.
- `appendBacklink` idempotency (`vault.js:420-430`); `addToMasterIndex`
  idempotency (`approvalQueue.js:205-230`).
- Read-side walk/reconcile semantics match pre-refactor (`__issue4_test.test.js`).

**Identified gaps (no dedicated test):**

- No unit test asserts the **exact scoring arithmetic** (e.g. "2 shared tags +
  title mention = 9"); weights are only observable via `mindlink link <a> <b>`
  CLI output (`cli.js:106` prints `score N: reasons`)
  (`linker-deep-dive.md` §10).
- No test for **asymmetric backlink on disk** (forward DB edge written, target
  backlink skipped when `canLink(target, draft)` is false) — only implicitly
  covered by the directional `canLink` test (`approve-linkmap-disk-dive.md` §7).
- No direct test for `applyLinkmap` **idempotency** (steady-state no-op) or the
  **re-reconcile-after-linkmap** branch (`sync()` line 80)
  (`reconcile-deep-dive.md` §8).
- No direct test that **removing a `[[link]]`** from a file drops the edge on
  next sync (the load-bearing "files win" promise for edge deletion)
  (`reconcile-deep-dive.md` §8).
