# Research: HTML interface features vs Graphify-like tools

- **Date:** 2026-07-19
- **Source:** read-only scout (`InterfaceFeatureResearch`) over Obsidian, Logseq, Foam,
  Dendron, Tana, and **Graphify** (`Graphify-Labs/graphify` — a Python CLI / Claude-Code skill
  that produces a **read-only report**; it has NO interactive UI). State of lfe-mindlink
  verified by reading `interface/` (index.html, classic.html, app.js, graphModel.js).
- **Trigger:** follow-up to `docs/research-graphify-architecture.md` — the user wants the
  interface-side feature comparison specifically.
- **Baseline (verified, not assumed):** lfe-mindlink already ships — 3D cloud + 2D force
  graph, full-text search, Ctrl+K command palette, backlinks (`backlinksBlock`),
  folder/tag/group filter UI (`state.filter` driven by explorer chips + cloud legend isolate),
  reader, AI chat, approvals, tag/group editors, hidden-group/folder toggles, consent card,
  manual/auto link. The real gaps are narrower than a first pass suggests.

## 1. Comparison table

Legend: ✅ Present · 🟡 Partial · ❌ Absent. "ours" = lfe-mindlink current.

| Capability | Obsidian | Logseq | Foam | Dendron | Tana | Graphify* | **lfe-mindlink** |
|---|---|---|---|---|---|---|---|
| Graph view | ✅ force/filters/local | ✅ pages graph | ✅ VS Code graph | ✅ hierarchy | ❌ outline | ❌ no UI | ✅ **3D + 2D** |
| Backlinks / unlinked | ✅ + unlinked | ✅ linked/unlinked | ✅ | ✅ | 🟡 refs | ❌ | 🟡 **backlinks ✅, unlinked ❌** |
| Outline | ✅ | ✅ first-class | ✅ | 🟡 schema | ✅ | ❌ | ❌ |
| Filter UI | ✅ tag/group/folder | 🟡 queries | 🟡 minimal | 🟡 schema | ✅ supertags | ❌ | ✅ **chips + legend isolate** |
| Canvas / whiteboard | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Search | ✅ omnisearch | ✅ | ✅ | ✅ lookup | ✅ live | 🟡 CLI | ✅ **full-text + palette** |
| Command palette | ✅ | 🟡 | ❌ | ✅ Lookup | 🟡 | ❌ | ✅ **Ctrl+K** |
| Mobile | ✅ apps | ✅ app | ❌ editor | ❌ | ✅ app | ❌ | ❌ **desktop only** |

\*Graphify has no UI — included only for its analysis pipeline (§3).

## 2. Top-5 features to add (cheap-first, architecture-fit)

**① Local / neighborhood graph isolation — LOW · HIGH**
Open the graph centered on the selected note, showing only its N-hop neighborhood (Obsidian's
"local graph"). `graphModel.js` already exposes `nodes`/`edges`; a `neighborhood(id, depth)`
walk over `state.model.edges` yields a sub-model both renderers consume — same pattern as the
existing `focusN1`/`focusN2` emphasis in index.html. Reuse, don't rebuild.

**② Unlinked mentions panel — MED · HIGH**
Scan note bodies for `[[target]]` strings not yet realized as edges; surface for one-click
`linkNotes` (Logseq unlinked-references). Engine already has `linkNotes` + autolink; UI just
scans `state.rawGraph.notes[].content` (or a new `/api/unlinked`) beside `backlinksBlock`.
Cheap because backlinks plumbing exists.

**③ Note outline panel — LOW · MED**
Heading tree of the open note, click-to-scroll (Obsidian/Foam outline). Pure client-side
parse of rendered markdown in the reader; no engine change. MED only because the 3D cloud
view has no obvious home for it — scope to reader / `classic.html` side panel.

**④ Graph minimap / overview — MED · MED**
Small static overview + viewport rectangle. Natural host is the 2D `classic.html` renderer;
a true minimap on the 3D perspective cloud is harder. Borderline — only worth it at large vaults.

**⑤ Hub-notes / importance ranking — MED · HIGH**
Rank nodes by degree/centrality, badge "hub" notes (Graphify's `god nodes`). `graphModel.js`
edges give degree for free (`cloud.degree` already exists in index.html). A sort + badge in
the palette/explorer is trivial.

**Explicitly NOT recommended (poor fit for a local-first Node/Tauri engine with two renderers):**
- **Canvas/whiteboard** (Logseq/Obsidian) — a freeform infinite canvas contradicts our two
  fixed renderers (3D perspective + 2D force); means a third renderer to maintain.
- **Native Mobile apps** — Tauri desktop + WebGL 3D cloud don't port to React-Native without
  a full second client. Both HIGH effort, LOW fit.

## 3. What Graphify's cluster/analyze stage suggests

Graphify's pipeline: `detect → extract → build_graph → cluster → analyze → report → export`.
Two transferable stages:
- `cluster(G)` adds a `community` attribute per node (community detection).
- `analyze(G)` returns `god nodes` (high-centrality hubs), `surprises`, `questions`.

For a markdown vault this maps onto ①/⑤: **auto-clusters** (color nodes by detected community,
not just top-level folder — we already color by folder via `cloud.sectionOf`), **hub notes**
(centrality → badge in ⑤), and an **importance/centrality sort** in the explorer. Good fit:
pure read over `graphModel.js` edges, runs locally, reuses color/legend + degree infra.
`surprises`/`questions` assume code-semantics — skip for a note vault.

## Bottom line
Highest-value, lowest-risk adds are **① local graph** and **⑤ hub-notes** (both nearly free
given `graphModel.js` + existing degree/color infra), then **② unlinked mentions** (backlinks
plumbing already exists). **③ outline** is cheap but view-scoped; **④ minimap** is optional.
Skip canvas + mobile. Graphify contributes the *analysis mindset* (cluster/centrality), not a
UI — and that mindset is already 80% buildable on our graph model.

## Sources
- Obsidian: https://pkmjournal.com/the-ultimate-beginners-guide-to-obsidian-01b1d34ba241 ; https://practicalpkm.com/obsidian-core-plugins-tier-list/
- Logseq: https://docs.logseq.com/ ; https://tfthacker.medium.com/logseq-a-powerful-tool-for-thought-9058dec80dbe
- Foam: https://foambubble.github.io/foam/ ; https://marketplace.visualstudio.com/items?itemName=foam.foam-vscode
- Dendron: https://wiki.dendron.so/notes/9MZBqhrijEM4QpZRa5t08/ ; https://wiki.dendron.so/notes/eea2b078-1acc-4071-a14e-18299fc28f47/
- Tana: https://outliner.tana.inc/learn ; https://evchapman.com/blog/3-ways-to-master-live-search-in-tana
- Graphify: https://github.com/Graphify-Labs/graphify ; https://github.com/Graphify-Labs/graphify/blob/v8/ARCHITECTURE.md ; https://graphify.com/glossary/community
