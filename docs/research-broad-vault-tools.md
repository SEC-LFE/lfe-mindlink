# Research: broader survey of local-first / self-linking vault tools

- **Date:** 2026-07-19
- **Source:** read-only scout (`BroadVaultToolResearch`) over ~18 tools beyond the six already
  covered (Obsidian, Logseq, Foam, Dendron, Tana, Graphify). Baseline lfe-mindlink verified:
  Tauri+Node desktop, markdown files = source of truth, SQLite index, AI linker, dual HTML
  renderers (3D cloud + 2D force) sharing `app.js` + `graphModel.js`; engine split into
  `vault/{walk,noteIO,wikilink,frontmatter,validate}.js`, `mutateExisting` envelope emitting
  `note-changed` (24/24 green).
- **Trigger:** user asked for "other projects with the same idea" — a wider comparison.
- **Companion docs:** `docs/research-graphify-architecture.md` (engine/arch),
  `docs/research-interface-features.md` (interface features).

## 1. Comparison table

L = linking model · G = graph view · LF = local-first · AI · P = extensible · Insight = missed idea.

| Tool | L | G | LF | AI | P | Notable insight we missed |
|---|---|---|---|---|---|---|
| **Roam** | block refs `((id))` + bidirectional | basic | no (cloud) | no | no | block-addressable references — link a sentence, not a file |
| **Athens** | bidirectional, Roam clone | yes | **yes** (Datascript) | no | partial | datalog query over the note graph as first-class |
| **Capacities** | backlinks, typed | no | no (cloud) | partial | no | object-type model: content typed, not generic files |
| **Reflect** | `[[wiki]]` + backlinks | yes | partial (E2E) | **yes** | no | daily-notes capture + outliner backlinks |
| **Mem** | auto-links by relevance | no | no (cloud) | **yes** | no | AI self-organization over manual folders |
| **SilverBullet** | wiki-links + queries | no native | **yes** (self-host) | Lua | **yes** | **query language over notes as a DB** — first-class queries |
| **Org-roam** | `[[file]]` + ID links | yes (emacs) | **yes** | no | **yes** | rename-proof `org-roam-id` permanent links |
| **Zettlr** | wiki-links (limited) | weak/tree | **yes** | no | partial | Zettelkasten ID + citation/PDF workflow |
| **Trilium** | note-tree + relations | relation maps | **yes** | no | **yes** | **attribute system** (typed K/V on any note) → relation maps |
| **SiYuan** | block refs + embeds | yes | **yes** | partial | **yes** | block embed/transclusion + attribute views |
| **AFFiNE** | block links | edgeless canvas | **yes** (CRDT) | yes | **yes** | edgeless canvas merges doc+whiteboard; CRDT sync |
| **Notable** | `[[wiki]]` | no | **yes** | no | partial | multi-vault; markdown-as-files, no DB |
| **Joplin** | note links | no | **yes** (sync/enc) | no | **yes** | E2E encrypted sync w/ conflict handling |
| **TiddlyWiki** | transclusion `{{t}}` | no | **yes** (single file) | no | **yes** | **transclusion/embed** — reuse content by reference |
| **Bangle.io** | wiki-links | no | **yes** (browser FS) | no | partial | File System Access API = serverless local-first |
| **MarkText** | none (editor) | no | **yes** | no | no | WYSIWYG inline MD ergonomics |
| **reflect-open** | `[[wiki]]` md folder | local | **yes** | agent-native | partial | **markdown-folder + AI-linker — closest twin to us** |
| **Tangent** | `[[wiki]]` + custom md | local | **yes** | no | partial | Obsidian-style md outliner; md-folder+graph is viable OSS |
| **SwarmVault** | md wiki + graph | yes | **yes** (Node/TS) | **yes** (RAG/MCP) | partial | hybrid SQLite FTS + embeddings + MCP server on a md vault |

## 2. What we missed — top transferable ideas

Prioritized for our markdown-file + Node/Tauri + dual-renderer reality.

**① First-class Queries over the note graph — MED · HIGH · HIGH**
SilverBullet's `query` blocks and Athens's Datalog show the highest-leverage gap: we treat
links as static edges but never let the user *ask* the graph ("all notes tagged X linking to Y
unlinked from Z"). Our SQLite index already stores tags/links — expose a safe read-only query
API (`/api/query?tag=&unlinkedFrom=`) consumed by the palette. **Build before any new viz.**

**② Transclusion / embeds — MED · HIGH · HIGH**
TiddlyWiki (`{{tiddler}}`) and SiYuan block-embeds reuse content by reference. We link notes
but can't embed a paragraph from another note into the reader. Render `![[note#heading]]` /
`{{note}}` in `app.js` reader by resolving against `state.rawGraph.notes`. Pure client-side,
no engine change. **Cheap, high value, matches our md model.**

**③ Rename-proof ID links — LOW · MED · MED**
Org-roam's `org-roam-id` means renaming/moving a file never breaks links. Our wikilinks are
filename-based; a rename orphans edges. Add an optional frontmatter `id:` (UUID) and resolve
links by id with filename as display alias. `wikilink.js` already parses; resolver change only.
**Small, but breaks `[[name]]` muscle-memory — gate behind a flag.**

**④ Attribute / typed-object metadata — MED · MED · MED**
Trilium's attribute system and Capacities's object-types let notes carry structured K/V (not
just `#tags`). Our frontmatter already parses arbitrary YAML; surface a queryable attribute
index in SQLite + a palette filter (`attr:status=done`). Extends, doesn't replace, tags.
**Natural extension of the validate/frontmatter split we shipped.**

**⑤ Local N-hop neighborhood + relation map — LOW · HIGH · HIGH**
Trilium relation maps + our existing `graphModel.js` degree/color infra make a local-graph
view nearly free. (Already flagged in `research-interface-features.md`; reaffirmed here.)

## 3. Ideas that would NOT fit (skeptical)

- **Object-based non-file storage (Capacities, Mem, Roam cloud):** proprietary DB, not markdown
  files. Porting abandons our source-of-truth contract. **NO.**
- **Block-DB / Datascript event-sourcing (Logseq/Athens/Roam):** block-level `((id))` refs need a
  block-addressed DB, not parsed markdown — a full rewrite. We already capture the envelope +
  event-emit upside without it (ADR 001). **NO** for block-DB; **PARTIAL** for the *query* idea.
- **Edgeless whiteboard canvas (AFFiNE):** a third renderer beside our 3D cloud + 2D force graph;
  maintenance cost > value. **NO** (already flagged).
- **CRDT multi-user sync (AFFiNE/Joplin):** real-time collab needs CRDT infra alien to
  single-user markdown + SQLite. Joplin's E2E *file* sync is interesting but out of scope for a
  desktop Tauri app. **PARTIAL/NO** — note the sync *pattern*, skip the CRDT.
- **Server/self-hosted model (SilverBullet, Trilium sync, SwarmVault):** assume a long-running
  server; our Tauri app is the runtime. SwarmVault's *MCP server* sliver is the only transferable
  bit (expose vault over MCP). **PARTIAL.**
- **Daily-notes-first capture (Reflect/Mem):** journaling UX contradicts our vault/note model;
  Mem's AI auto-org replaces user agency we deliberately keep. **NO** — reflect-open's md-folder
  part is the fit, not the daily-notes part.

## 4. Closest open-source twins (mine for the seam)

- **`team-reflect/reflect-open`** — open-source Reflect rewrite around a folder of Markdown
  files with `[[wiki links]]`, local-first, AI-agent-friendly. Closest architecture twin to
  lfe-mindlink; a reference implementation for the md-folder + AI-linker seam.
  https://github.com/team-reflect/reflect-open
- **`suchnsuch/Tangent`** — Obsidian-inspired local-first md outliner with wiki links + custom md
  syntax; confirms md-folder + graph is a viable OSS pattern. https://github.com/suchnsuch/Tangent
- **`SwarmVault`** — local-first Node/TS RAG knowledge graph over markdown (SQLite FTS +
  embeddings + MCP); relevant only for the optional MCP-exposure idea.

## Bottom line
The highest-value, most-transferable misses are **① first-class queries** (we have the SQLite
index; just expose it), **② transclusion/embeds** (pure client-side, fits our md model), and
**④ attribute metadata** (extends our frontmatter split). **③ rename-proof IDs** is cheap but
UX-disruptive (gate behind a flag). The "same idea" field is crowded and mostly reinforces our
markdown-file + dual-renderer + AI-linker choice; the only true architectural twin worth
studying is **reflect-open**. Reject object-DB, block-DB/Datascript, whiteboard, and CRDT as
poor fits for a local-first Node/Tauri engine.

## Sources
Roam https://roamresearch.com/ · Athens https://athensresearch.github.io/docs/user_guide/installation ·
Capacities https://docs.capacities.io/reference/content-types · Reflect https://reflect.app/ ·
Mem https://get.mem.ai/ · SilverBullet https://silverbullet.md/ · Org-roam https://github.com/org-roam/org-roam ·
Zettlr https://www.zettlr.com/ · Trilium https://github.com/TriliumNext/Trilium · SiYuan https://b3log.org/siyuan/en/ ·
AFFiNE https://affine.pro/ · Notable https://notable.app/ · Joplin https://joplinapp.org/ ·
TiddlyWiki https://tiddlywiki.com/static/Transclusion.html · Bangle.io https://bangle.io/ ·
MarkText https://github.com/marktext/marktext · reflect-open https://github.com/team-reflect/reflect-open ·
Tangent https://github.com/suchnsuch/Tangent · SwarmVault https://github.com/tehtbl/awesome-note-taking
