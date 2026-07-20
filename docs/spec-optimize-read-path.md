# Spec: Optimize the read/index path (incremental sync, cheap reads, scalable client)

_Pre-feature performance work for LFE Mindlink. Published from the optimization audit
(`optimization-report.html`). Optimization only — no new product capabilities._

## Problem Statement

As the owner of a LFE Mindlink vault, the experience gets slower the bigger my vault gets,
and not just at home-directory scale — even at personal-vault scale the app does far more
work than the moment calls for. The root cause is that the engine pays a **full-vault
reconcile on every read**: opening or refreshing the graph, running a search, and sending a
chat message each trigger a complete `sync()`, and the interface polls the graph endpoint
every few seconds while visible. Every one of those triggers re-walks every `.md` file,
re-parses every note's frontmatter, and wipes and rebuilds the entire `links` table — even
when nothing on disk changed. The interface is smart enough to skip re-rendering when the
graph payload is byte-identical, but the engine has already paid the full cost to produce
that payload.

The result is wasted CPU and disk I/O, a janky 3D cloud on large vaults, and a system that
cannot grow to the advertised device-root scale without fighting itself. None of this is a
correctness problem — the "files win" invariant and two-tier approval model are intact — it
is purely that the expensive paths run far more often, and skip far less, than they should.

## Solution

Make the read/index path **incremental and conditional** so the engine only does work
proportional to what actually changed, and the client only re-renders when something did.
Concretely:

- **Incremental reconcile.** The Indexer tracks a cheap per-note fingerprint
  (mtime + size, content hash on conflict) in the SQLite index. `sync()` walks and `stat`s,
  but parses, upserts, and rebuilds edges only for notes whose fingerprint moved; vanished
  notes are still dropped (files win). The "files win" guarantee is preserved exactly — only
  the amount of re-work is reduced.
- **No wholesale `links` rebuild.** Edges are derived only for notes whose wikilink-bearing
  content changed, instead of a `DELETE FROM links` + full re-insert on every sync.
- **Server short-circuit when stable.** `sync()` computes a vault-level fingerprint first and
  returns the cached result when nothing moved, so the interface's periodic poll costs
  essentially nothing while the vault is idle.
- **Cheap embeddings.** The embedding path consumes the same fingerprint, so
  `ensureEmbeddings` re-reads and re-embeds only files that changed, not every active note.
- **Fast deterministic linking.** The linkmap inline-linker scans each line once with a
  combined longest-first regex instead of per-term scanning, preserving first-mention,
  skip-rules, and link-group (`canLink`) gating — and stays cheap enough to run on every sync.
- **Indexed search.** Full-text search is backed by an FTS5 index populated at sync (only
  changed notes re-indexed), returning ranked hits instead of reading every file and scanning
  with `indexOf`.
- **Cached read-model.** The active-notes list is cached and invalidated at sync; link
  scoring memoizes per-note token sets and unpacked embedding vectors across drafts.
- **Scalable cloud.** The 3D cloud layout uses a Barnes-Hut quadtree approximation and
  persists positions, re-laying-out only when the node/edge set changes; the legacy
  simulation remains the seed for small vaults to preserve visual parity.
- **Push instead of poll.** The HTTP bridge finally subscribes to the existing
  `note-changed` / approvals EventEmitter seam and exposes an SSE stream, so the interface
  refreshes on real events and an idle vault triggers zero reconcile work.

The visible outcome: the app feels instant at personal-vault scale and stays usable at
device-root scale, and every AI/disk action remains inspectable through the same
approval queue and chat log.

## User Stories

1. As the vault owner, I want the graph to load instantly when nothing on disk changed, so
   that I am never waiting on a full reindex just to look at my notes.
2. As the vault owner, I want a periodic refresh of an idle vault to cost nothing, so that
   leaving the app open does not churn my CPU or disk in the background.
3. As the vault owner, I want the engine to skip re-parsing notes I haven't touched, so that
   sync time grows with the number of changes, not the size of the vault.
4. As the vault owner, I want edges (links) to be rebuilt only for notes whose `[[wikilinks]]`
   actually changed, so that adding one note does not recompute the entire graph.
5. As the vault owner, I want editing a note in Obsidian to be reflected in the cloud within
   seconds without a full reindex, so that the interface feels like a live lens onto the disk.
6. As the vault owner, I want search results to appear immediately as I type, so that I can
   find a note as fast as I think of it.
7. As the vault owner, I want search to rank the most relevant notes first, so that the note I
   mean surfaces at the top rather than after a full file scan.
8. As the vault owner, I want search to work even when embeddings are unavailable, so that
   discovery never depends on the local model being present.
9. As the vault owner, I want adding a note (asking the linker to draft) to not re-read my
   entire vault, so that drafting stays fast as the vault grows.
10. As the vault owner, I want semantic linking quality to stay the same after optimization,
    so that the embeddings upgrade I already have keeps working.
11. As the vault owner, I want my `linkmap.md` rules to keep linking on every sync, so that
    deterministic auto-linking is unchanged in behavior — only faster.
12. As the vault owner, I want first-mention inline linking (Wikipedia-style `[[links]]`) to
    still pick the first mention and never link inside code, headings, or `## Related` lines,
    so that the linking rules I rely on are untouched.
13. As the vault owner, I want link-group policy (`canLink`) to still gate which notes may
    link to which, so that private/hidden grouping rules are respected exactly as before.
14. As the vault owner, I want the approval queue and two-tier model to be completely
    unchanged, so that new files still wait for my approval and edits still apply immediately.
15. As the vault owner, I want the 3D cloud to stay smooth when my vault has thousands of
    notes, so that the immersive view remains usable at device-root scale.
16. As the vault owner, I want the cloud's node positions to be stable across refreshes unless
    the structure changes, so that the view does not jump around while I am reading.
17. As the vault owner, I want the cloud to look the same as it did before on a small vault,
    so that the visual-parity regression contract holds.
18. As the vault owner, I want the interface to update the moment I (or the AI) change a note,
    so that I do not have to wait for a polling interval to see my own changes.
19. As the vault owner, I want an idle vault to trigger zero engine work, so that push
    replaces the old timer-based polling.
20. As the vault owner, I want the graph, search, chat, and approvals data to remain formatted
    exactly as today's interface expects, so that no UI rewrite is required.
21. As the vault owner, I want wikilinks in a note to resolve instantly when rendered, so that
    the reader does not slow down as the vault grows.
22. As the vault owner, I want the engine to remain a faithful mirror of the files (files win),
    so that deleting or editing a `.md` still self-heals the index on next sync.
23. As the vault owner, I want this work to land before any new features, so that the
    foundation is fast before it grows.
24. As the engine maintainer, I want the reconcile logic to stay a single, injectable seam, so
    that I can test incremental behavior without standing up the whole app.
25. As the engine maintainer, I want the existing `note-changed` event to finally drive the
    interface, so that the EventEmitter seam the architecture already describes is fulfilled.
26. As the engine maintainer, I want the optimization to add only additive cache structures
    (fingerprints, FTS5), so that the notes/links/tags tables and their contracts are
    unchanged.

## Implementation Decisions

- **Single highest seam.** All read-path optimization is expressed through the existing
  `Engine` facade and its `Indexer` seam; tests drive it with an injected mock adapter
  against a temp vault + real SQLite, asserting observable output (graph counts, search
  ranking, sync no-op), never DB internals.
- **Incremental Indexer.** `sync()` / reconcile consumes a per-note fingerprint (mtime +
  size; content hash resolves ties / cross-platform ambiguity) stored in the SQLite index.
  The walk `stat`s every path but parses, upserts, and re-derives edges only for notes whose
  fingerprint differs from the last successful sync. Vanished notes are still deleted. The
  "files win" invariant is preserved — only the volume of re-work shrinks.
- **Scoped edge rebuild.** Edges are recomputed only for notes whose wikilink-bearing content
  changed (the same notes the fingerprint flags), replacing the full `DELETE FROM links` +
  re-insert on every sync.
- **Vault-level short-circuit.** `sync()` first computes a cheap vault fingerprint (from the
  walk + stat, no parse); if unchanged it returns the cached result. This removes the cost of
  the interface's periodic poll while idle and is safe to land before the deeper incremental
  work.
- **`Query.getGraph` / `Query.search` no longer force a full reparse.** They continue to call
  `sync()` but now benefit from the incremental / short-circuit behavior; their JSON contract
  is unchanged.
- **Embeddings consume the fingerprint.** The embedding refresh re-reads and re-embeds only
  files whose fingerprint moved. The content hash already stored on each note is populated
  during the incremental parse so embeddings never re-hash.
- **Linkmap uses a combined longest-first regex.** `inlineLinkBody` builds one
  alternation regex (longest term first) and walks each line once, preserving first-mention
  per target, the code/heading/`Related:` skip rules, and `canLink` gating. Behavior is
  unchanged; cost drops from per-term scanning to a single pass.
- **FTS5-backed search.** A full-text index is populated at sync, re-indexing only changed
  notes; search queries it for ranked hits. The index is a cache — files remain the source of
  truth, and a reconcile still rebuilds it from disk.
- **Cached read-model.** The active-notes list is cached and invalidated at sync; link scoring
  memoizes per-note token sets and unpacked embedding vectors across drafts.
- **Scalable cloud layout.** The 3D cloud uses a Barnes-Hut quadtree approximation and
  persists positions; a full re-layout runs only when the node/edge set changes. The legacy
  simulation remains the seed for small vaults to honor the existing visual-parity regression
  test.
- **Push over poll.** The HTTP bridge subscribes to the existing `note-changed` /
  approvals EventEmitter and exposes an SSE stream; the interface refreshes on events instead
  of a timer. An idle vault therefore triggers zero reconcile work.
- **Resolution + tag caches.** Wikilink resolution uses a built-once lookup map; tag-name → id
  is resolved via an in-memory cache during reconcile.
- **Schema (additive only).** New per-file fingerprint metadata in the index and an FTS5
  virtual table. The `notes` / `links` / `tags` tables and the two-tier approval flow,
  `linkmap.md` format, and wikilink syntax are unchanged.
- **Respects ADR 001.** The NoteMutation envelope (`mutateExisting` → guard → mutate →
  re-sync, emitting `note-changed`) is untouched; this work wires the emitted event to the
  bridge rather than adding a new mutation path.

## Testing Decisions

- **What a good test is.** Tests assert external, observable behavior — graph payload counts,
  search ranking order, sync being a no-op when unchanged, embeddings touching only changed
  files, linkmap idempotency, and `canLink` gating — not algorithm specifics, iteration
  counts, or DB row internals.
- **Modules tested.** The `Engine` facade (with injected mock adapter) against a temp vault +
  real SQLite is the highest seam and covers Indexer/Query behavior end to end. The linker's
  `inlineLinkBody` first-mention + skip-rules + `canLink` gating is tested as a unit. The 3D
  cloud layout is covered by the existing visual-parity harness.
- **Prior art.** `engine.acceptance*.test.js` (reconcile add/remove, link-group
  directionality, approve end-to-end, getGraph/search shape), `noteMutation.test.js`
  (`note-changed` emit), `__issue4` / `__issue7` / `__issue8` tests (indexer seam and
  incremental reconciliation), and `__mindlink_ui_test.mjs` (layout parity).
- **New test to add.** A "sync differential" test: after an initial sync, touching exactly one
  note yields exactly one reparsed note and only that note's edges rebuilt; an unchanged vault
  yields zero reparse and a byte-identical graph payload. Plus an FTS5-vs-file-scan search
  equality test confirming ranked results match the current scan.

## Out of Scope

- Any new product feature from the existing research docs: local/neighborhood graph,
  unlinked-mentions panel, transclusion/embeds, first-class query API, hub/centrality ranking,
  outline panel, minimap, canvas/whiteboard, or mobile apps.
- New AI providers or changes to the provider abstraction.
- Desktop packaging / Tauri build changes.
- Modifying the `notes` / `links` / `tags` table contracts or the two-tier approval model.
- Multi-user, sync, or collaboration.
- Schema migrations that alter existing tables (only additive cache structures are introduced).

## Further Notes

- **Sequencing gate.** Land the P0 stop-the-bleed changes (server short-circuit, incremental
  reconcile, scoped edge rebuild) and the P1 cheap-reads changes (cached listNotes,
  fingerprint-aware embeddings, combined-regex linkmap, FTS5 search) before any feature work.
  The features in the research docs sit on top of this read path; landing them on the current
  per-read full reconcile would multiply cost instead of value.
- **Companion artifact.** `optimization-report.html` holds the current-vs-proposed code
  detail, the prioritized table (O1–O12), and the before/after cost comparison. This spec is
  the implementation contract; the report is the rationale.
- **Foundation for future features.** The FTS5 index and the finally-wired `note-changed`
  event are also the seams the proposed first-class query API and push-driven UI features
  would build on — optimization now, enabler later.
- **Invariant discipline.** Every change must preserve "files win", two-tier approval, and
  `canLink` link-group policy; the test suite encodes these as the acceptance bar.
