# Research: what other vault/graph tools do that lfe-mindlink may have missed

- **Date:** 2026-07-19
- **Source:** read-only scout (`VaultToolingResearch`) over Obsidian, Logseq, Foam,
  Dendron, Tana, and **Graphify** (`Graphify-Labs/graphify`) — a Python CLI that builds a
  read-only knowledge graph from a folder via a strict pipeline.
- **Trigger:** the architecture review (`local://architecture-review-2026-07-19.html`)
  surfaced 4 candidates; this memo pressures them against external practice to find
  advantages we overlooked.
- **Context:** Candidate #1 (NoteMutation envelope) is **already implemented** (ADR 001,
  `engine/src/core/noteMutation.js`). This memo therefore treats Q1 as "what the envelope
  should *also* do," and evaluates Q2–Q4.

## What the tools do

| Tool | Mutation model | Vault/file layer | UI / views | Graph |
|------|----------------|------------------|------------|--------|
| **Obsidian** | single `app.vault` API + event emitter (`create`/`modify`/`delete`/`rename`); plugins are isolated `addCommand`s | `Vault` class owns FS | plugin host, swappable core plugins | force-directed canvas (d3-force) as a core plugin |
| **Logseq** | **DataScript** immutable Datalog; every change is a `transact!` → undo/redo is free (re-apply a DB snapshot) | block = entity (not parsed text) | React over the same DB | React force-graph over the same DB |
| **Foam** | delegates FS to VS Code `FileSystemProvider`; thin `foam-vscode` + `note-graph` packages | no bespoke walker | VS Code extension | separate `note-graph` viz package |
| **Dendron** | monorepo: `packages/engine` is a standalone Node package with command/lookup boundary | engine package separate from UI package | VS Code package consumes engine | (editor-centric) |
| **Tana** | "Everything is a Node" graph DB; outliner is one projection | supertags = typed schema layer | cloud, not local-first | UI is a projection of the node DB |
| **Graphify** | **pipeline** `detect→extract→build_graph→cluster→analyze→report→export`; each stage a pure fn over plain dicts / NetworkX graph; a `validate.py` enforces `{nodes,edges}` with `EXTRACTED|INFERRED` confidence | strict **schema-validate boundary** between extract and build | read-only, no editor | NetworkX graph, one data model |

Citations: Obsidian [Plugins](https://docs.obsidian.md/Plugins/Guides/Add%20commands) /
[Vault API](https://docs.obsidian.md/Reference/TypeScript/Classes/Vault); Logseq
[DataScript](https://github.com/tonsky/datascript) / [undo #10140](https://github.com/logseq/logseq/issues/10140);
Foam [foambubble/foam](https://github.com/foambubble/foam); Dendron
[github.com/dendronhq/dendron](https://github.com/dendronhq/dendron); Tana
[nodes-and-references](https://outliner.tana.inc/learn/features/nodes-and-references);
Graphify [ARCHITECTURE.md](https://github.com/Graphify-Labs/graphify/blob/main/ARCHITECTURE.md).

## Recommendations we may have missed

### Q1 — Mutation envelope (ours exists; extend it)
Our `mutateExisting` (ADR 001) centralizes the guard + exists + re-sync but is **fire-and-forget**:
callers re-`sync()` and the views re-render by polling/refresh. Two upstream wins we didn't capture:

1. **Event emit.** Obsidian wraps every vault mutation in one event emitter. Add
   `ctx.emit('note-changed', { path, before })` (or a tiny pub/sub) inside `mutateExisting`
   so the 3D cloud, 2D graph, and indexer *react* instead of being re-synced by hand.
   *Tradeoff:* tiny coupling; the Tauri bridge already round-trips events, so this fits.
   **Confidence: high.**
2. **Snapshot undo.** Logseq gets O(1) undo because the DB is immutable + transactional.
   A markdown source-of-truth can't be Datascript, but a *bounded transaction stack* in the
   envelope — stash `{path, beforeContent}` before the mutator, expose `undo()` — captures
   most of the value. *Tradeoff:* snapshot storage (cheap for markdown); more rework than the
   event hook. **Confidence: medium.**

**Verdict:** event-emit is a cheap, high-value add to the envelope we just built. Full
event-sourcing/Datascript port is **not** warranted for a file-backed local-first engine.

### Q2 — Vault module boundary (Candidate #2, still open)
Our `vault.js` is ~469 lines mixing walk / parse / wikilink / frontmatter. Graphify's
**pipeline + `validate.py` boundary** is the cleaner seam the bag lacks. Adopt:
- Split into `core/vault/walk.js` / `noteIO.js` / `wikilink.js` / `frontmatter.js`
  (exports already exist — low risk, mostly re-export churn).
- Add a **schema-validate boundary** between parse and engine: reject malformed notes at the
  edge, mirroring Graphify's `validate_extraction`. *Confidence: high.* Foam/Dendron confirm
  the engine-package split is the right analog when you can't delegate FS to a host.

### Q3 — Interface shared shell (Candidate #3, still open)
`index.html` (4895) and `classic.html` (2326) share **22 identical top-level functions**
(`act`, `api`, `openNote`, `renderApprovals`, `sendChat`, `noteTagsEditor`, `applyHiddenFilter`,
…) — the reader/chat/approvals/tag-editor shell. Obsidian answers with a *plugin host + stable
app core*; Dendron splits engine/UI packages; Tana's "UI is a projection" reinforces it.
Adopt: extract `app.js` (state, vault bridge, topbar/explorer/panel) + a `views/` registry;
each HTML loads `app.js` and supplies only its renderer (3D cloud vs 2D graph).
*Tradeoff:* one-time refactor of two large files; must preserve the Tauri bridge.
**Confidence: high.**

### Q4 — Graph rendering (cross-cuts Candidate #3)
the ThreeJS bundle for the cloud, so 2D is nearly free. **Confidence: high.** Obsidian/Logseq
both prove "one data model, swappable view" scales.

## Bottom line
Highest-value, lowest-risk misses: **Q1 event-emit** (cheap add to the envelope we just
shipped) and **Q2 vault split + validate-at-boundary**. Q3/Q4 are larger refactors with clear
upstream proof (Obsidian plugin host, vasturiano shared-physics). A full Datascript/event-sourcing
port is **not** warranted — the envelope + schema-boundary patterns capture the upside without
the cost.

## Status (2026-07-19)
All three proposed steps are **implemented and verified**:
1. **Q1** — `mutateExisting` emits `note-changed` via an in-process `EventEmitter` on the `ctx` facade (`engine.js`); tested in `noteMutation.test.js`. No live UI push yet (the HTTP bridge polls) — this is the seam it will subscribe to.
2. **Q2** — `vault.js` split into `vault/{walk,noteIO,wikilink,frontmatter}.js` + `vault/validate.js` (`validateNote` boundary wired into `indexer.js`). Monolith deleted; 13 importers updated; engine suite green 24/24.
3. **Q3 + Q4** — `interface/app.js` shared shell extracted (22 shared functions + state + `api()` bridge + reader/chat/approvals/tag-editor); `interface/graphModel.js` (`buildGraphModel`, nodes/edges/`isVisible`) backs both views so per-view filtering is no longer duplicated. `mindlink-ui.js` contract intact; interface test passes.
