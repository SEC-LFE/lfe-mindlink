# CONTEXT.md — LFE Mindlink

Ubiquitous language for the `lfe-mindlink` project. This file is the glossary the
engineering skills read before exploring the codebase. It is intentionally a seed;
`/domain-modeling` extends it lazily as terms and decisions get resolved.

## What this product is

An **AI-assisted, self-linking knowledge vault** ("the vault"): a personal, local-first
knowledge base where notes are auto-linked by an AI linker. It runs as a Tauri desktop
app — a Node engine (`engine/`), a web interface (`interface/`), and a Rust shell
(`src-tauri/`) — and ships a terminal-side companion.

## Glossary

- **vault** — the user's whole knowledge store on disk; the top-level root directory of notes.
- **note** — a single document in the vault (a markdown file). The atomic unit the UI renders
  as a "dot" in the cloud and a "definition panel" in the reader.
- **group / tag** — classification metadata attached to a note; groups and tags drive explorer
  tree grouping, tag filters, and graph coloring. A group carries **traits** that govern two
  independent policies: **link eligibility** (may a note in group G carry a link to a note in
  group T — the `linker`'s `canLink` rule) and **visibility** (should a note be shown in search
  / the graph — the `hidden` trait suppresses it behind a session-only reveal toggle).
  `hidden` and `private` (ai-restricted) are traits, not separate link rules; eligibility and
  visibility are distinct and must not be re-implemented as one check.
- **wikilink** — an inline `[[link]]`-style reference from one note to another; the linker
  resolves and maintains these. Rendered excerpt links refocus the cloud.
- **cloud** — the immersive 3D field view of the vault (default face); every note is a dot,
  positioned by a hand-rolled perspective renderer; depth-faded by link degree.
- **workbench** — the alternate face (toggle `w`): topbar + explorer + center stage
  (graph / reader / settings tabs) + chat/approvals dock + status bar. Shares all DOM/state
  with the cloud.
- **linker** — the engine subsystem that discovers, scores, and writes links between notes;
  the "self-linking" core of the product.
- **pending / approval queue** — AI-proposed edits (link suggestions, note edits) that wait
  for the user's explicit approval before hitting disk. Amber = pending everywhere; nothing
  happens on disk without an approval.
- **chat / approvals dock** — the conversation surface with the AI and the queue of pending
  turns (dashed + amber badges), separated as CHAT / APPROVALS side tabs.
- **NoteMutation envelope** — the shared "mutate an existing note" primitive (ADR 001): one deep module `engine/src/core/noteMutation.js` owns the guard → mutate → re-sync contract via `mutateExisting(relPath, mutator)`. Every existing-note edit (setTags/setGroup/saveNote/editNote/autolinkNote/linkNotes + the reset allow-set) routes its path-escape + exists check and post-`sync()` through it, so the safety contract lives in one place. `absInsideVault` is the single strict escape predicate (rejects the vault root and traversal).
- **engine facade / ctx** — the object the Engine hands each sub-controller (see `engine.js`). It exposes `vaultPath`, `db`, `settings`, `sync`, `adapter`, `groupsConfig`, `indexer`, plus the ADR 001 additions `noteGroup(relPath)` and `invalidateAdapter()`. Controllers resolve a note's group and drop the cached AI adapter *through ctx*, never via `ctx.engine` internals.

- **cloud** — the immersive 3D view of the vault: every note is a dot, every link a **thread**.
  Its *decisions* live in the **cloud model** (`interface/cloudModel.js`, pure, Node-tested);
  `index.html` only paints.
- **cloud model** — two steps. The **cloud context** (`buildCloudContext`) is rebuilt when the
  graph, selection, focus, hover or filter changes: neighbourhoods, per-note **emphasis**, the
  **centre**, which notes get a label. The **frame plan** (`planFrame`) runs every frame:
  projection, which threads show, label placement and overlap culling.
- **selected / focus / hover** — three distinct things, deliberately. **selected**: the note
  selected in the app (survives closing the note card). **focus**: the note whose card is open
  (closing the card clears it, and the emphasis with it). **hover**: the note under the pointer
  (previews focus's emphasis when nothing is focused). Do not collapse them into one "selection".
- **centre** — derived, never stored: the selected note if it exists, else the most-connected
  real note. It is the keyboard entry point, not a user action.
- **thread** — a drawn link in the cloud. Hidden until a note is selected or focused (then only
  that note's threads show), unless "all lines" is on. Pending (unapproved) threads always show.
- **emphasis** — how strongly a note is drawn: 1 in the focus's neighbourhood, 0.45 two hops
  away, 0.12 receded or filtered out. A filter never dims the focus's neighbourhood or pending notes.

## Conventions the skills must follow

- Follow the design system in `DESIGN.md`: one accent (teal) spent only on state, amber only
  for pending, JetBrains Mono for every fact, Inter only for prose.
- Every AI action on disk stays inspectable in the queue or chat log — no silent writes.
- New UI must be built against CSS custom properties, never hardcoded colors.

See `docs/agents/domain.md` for how skills consume this file and `docs/adr/` for decisions.
