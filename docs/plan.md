**Vaultmind**

*An AI-Assisted, Self-Linking Knowledge Vault Built on Obsidian*

Personal Project Plan · Draft v1 · July 2026

1\. Vision

Vaultmind turns a scattered collection of files, notes, and
half-remembered ideas into a single living knowledge graph. A master
index file anchors everything and links out to individual Markdown notes
--- one per project, concept, or topic. Every note can link to every
other note, so the whole vault forms a graph you can see, not just a
folder you have to remember.

The distinguishing idea is that the graph writes and links itself.
Instead of manually creating and wiring up every note, you describe what
you want captured --- a new concept, a project update, a connection
between two ideas --- and the system drafts the Markdown file, places it
correctly, and wires the links. Small edits (fixing a typo, adding a
line, updating a link) happen automatically. New files always wait for
your approval before they\'re written.

This is a personal tool, built to work with Obsidian rather than compete
with it. Obsidian remains the viewer and graph renderer; Vaultmind is
the intelligence layer that keeps the vault organized and growing.

2\. How This Compares to What Already Exists

Several open-source and AI-native tools solve adjacent problems. None
combine local-first Obsidian-compatible Markdown with an AI layer that
both drafts content and manages linking with a human-approval gate. The
table below places Vaultmind against the closest references.

  ---------------------------------------------------------------------------------------
  **Tool**       **Local-first / **Graph view**  **AI writes     **AI        **Approval
                 Markdown**                      content**       manages     workflow**
                                                                 links**     
  -------------- --------------- --------------- --------------- ----------- ------------
  Obsidian       Yes             Yes (manual     No (plugins     No          N/A
  (base)                         links)          only)                       

  Logseq         Yes             Yes             No              No          N/A

  SiYuan         Yes             Yes             Partial         No          N/A
                                 (block-level)                               

  Anytype        Partial (own    Yes             No              No          N/A
                 format)                                                     

  Blinko         Yes             Yes             Partial         No          N/A
                 (self-hosted)                   (capture)                   

  Constella      No (cloud       Yes             Yes             Partial     No
                 canvas)         (graph-first)   (suggestions)               

  Vaultmind      Yes             Yes (via        Yes             Yes         Yes, for new
  (this plan)                    Obsidian)                                   files
  ---------------------------------------------------------------------------------------

Logseq is the closest philosophical match: open source, local-first,
block-based linking. It\'s a strong fallback if an Obsidian-specific
approach hits a wall, since its file format is also plain Markdown with
wikilinks. SiYuan\'s block-reference model is worth borrowing
conceptually for fine-grained linking. Constella is the clearest proof
that graph-first, AI-assisted note systems are viable, but it\'s a
closed cloud product --- Vaultmind stays local and file-based.

3\. Core Design Decisions

**Platform:** Works with Obsidian and its existing vault format (plain
Markdown + wikilinks). No competing app forces a data migration; if
Obsidian ever becomes a blocker, Logseq is the documented fallback since
it reads the same file conventions.

**AI involvement:** Two-tier: small edits (typo fixes, appending a line,
updating an existing link) apply automatically. Anything that creates a
new file requires a review-and-approve step before it\'s written to
disk.

**AI backend:** Provider-agnostic. A thin adapter layer supports the
Claude API first, with room to add local models (via Ollama or similar)
or other hosted providers without touching core logic.

**Interaction:** Both a chat-style interface (plain language requests)
and a CLI (scriptable commands) drive the same underlying engine.

**Ingestion:** Phase one starts fresh --- new notes only. Bulk ingestion
of existing messy files (PDFs, old notes, documents) is a deliberate
later phase, once the core linking and generation logic is proven.

**Audience:** Personal tool. No multi-user, sync, or collaboration
concerns in the initial build.

4\. System Architecture

4.1 Components

-   Vault (Obsidian-compatible): plain .md files on disk, organized in
    folders, linked via \[\[wikilinks\]\], readable and editable
    directly in Obsidian at any time.

-   Index engine: maintains the master index file and a lightweight
    metadata store (e.g. a local SQLite database or a folder of YAML
    frontmatter) tracking every note, its tags, and its links --- this
    is what lets the system reason about the graph without re-reading
    every file each time.

-   AI adapter layer: a single interface (generate(prompt, context) →
    draft) with swappable backends --- Claude API to start, others
    pluggable later.

-   Linker: given a new or edited note, proposes wikilinks to existing
    notes based on shared concepts, tags, or explicit references, and
    updates backlinks on the target notes.

-   Approval queue: holds AI-drafted new files with a diff-style preview
    until you accept, edit, or reject them.

-   Interfaces: a CLI for direct commands and a chat interface for
    natural-language requests, both calling the same core engine.

4.2 Data Flow (adding a new concept)

-   1\. You describe the concept via chat or CLI.

-   2\. The AI adapter drafts a Markdown file with frontmatter (title,
    tags, created date).

-   3\. The linker scans the metadata store for related notes and
    proposes links in both directions.

-   4\. The draft + proposed links appear in the approval queue.

-   5\. On approval, the file is written into the vault, the master
    index is updated, and backlinks are added to related notes.

-   6\. Obsidian picks up the new file and link edges automatically ---
    no import step needed, since it\'s just reading the same folder.

4.3 Small Edits vs. New Files

The line is deliberately simple to keep the automation predictable:
anything that only modifies content already on disk (fixing text, adding
a bullet, refreshing a link that broke) applies automatically. Anything
that creates a new .md file always stops at the approval queue first.
This avoids a vault silently filling up with AI-authored notes you never
reviewed.

5\. Build Phases

Phase 0 --- Foundations (1--2 weeks)

-   Decide on Obsidian vault structure: top-level folders (e.g.
    Projects, Concepts, Cybersecurity, AI, Index).

-   Set up the master index file by hand as a starting skeleton.

-   Choose the metadata store (SQLite is recommended: lightweight,
    queryable, no server needed) and define its schema: note path,
    title, tags, created/modified dates, outbound links.

-   Stand up the AI adapter with a single provider (Claude API) behind a
    generic interface so swapping providers later is a config change,
    not a rewrite.

Phase 1 --- Core Loop, Manual Trigger (2--3 weeks)

-   Build the CLI: commands to add a concept, edit a note, and list
    pending approvals.

-   Implement drafting: prompt template that generates a well-formed
    Markdown note (frontmatter + headings + content) from a short
    description.

-   Implement the approval queue as a simple local review step (e.g.
    print the diff, confirm in the terminal).

-   Implement the linker\'s first version: keyword/tag overlap against
    the metadata store to propose links.

-   Test end-to-end by adding 10--15 real notes and checking the
    resulting graph in Obsidian.

Phase 2 --- Chat Interface and Dedicated App (3--4 weeks)

-   Build the standalone interface (graph + chat, see Section 8) as
    static HTML/CSS/JS, calling the same engine the CLI already uses ---
    this can be developed and tested in a plain browser tab before any
    packaging work starts.

-   Scaffold the Tauri shell around it and confirm the Node engine runs
    correctly as a sidecar process on both Windows and Linux.

-   Refine the linker using embeddings or semantic similarity instead of
    keyword overlap, for better link suggestions as the vault grows.

-   Add small-edit automation: safe, reversible edits (typo fixes, link
    repairs, appending to existing notes) skip the approval queue.

Phase 3 --- Provider Flexibility (1 week)

-   Formalize the adapter interface if it wasn\'t already
    provider-agnostic from Phase 0.

-   Add a second backend (e.g. a local model via Ollama) to confirm the
    abstraction actually holds up.

-   Add simple config to choose provider per-task if useful (e.g. local
    model for quick edits, Claude for higher-quality drafts).

Phase 4 --- Ingestion of Existing Files (2--4 weeks, later)

-   Build importers for the messiest existing formats first (PDFs, plain
    text dumps, old notes).

-   Run existing files through the same drafting/linking pipeline:
    extract content, summarize into a proper note, propose links, queue
    for approval.

-   Batch-review imported drafts rather than one-by-one, since volume
    will be higher than organic note creation.

6\. Suggested Tech Stack

  -----------------------------------------------------------------------
  **Layer**     **Suggested choice**         **Why**
  ------------- ---------------------------- ----------------------------
  Vault format  Plain .md + YAML frontmatter Native Obsidian
                                             compatibility, zero lock-in

  Metadata      SQLite                       Local, zero-config, fast
  store                                      enough for a personal vault,
                                             easy to query for linking

  Core engine   Node.js                      Runs as a Tauri sidecar
                                             process; one language covers
                                             engine, CLI, and interface

  Desktop shell Tauri (Rust)                 Small, fast native app for
                                             Windows and Linux; no Docker
                                             or Chromium bundling needed

  AI adapter    Thin interface over Claude   Best-in-class drafting
                API (Anthropic SDK)          quality to start; swappable
                                             later

  CLI           Typer (Python) or Commander  Fast to build, familiar
                (Node)                       patterns

  Chat          Simple local web UI or       Avoids building a full app
  interface     terminal chat loop           shell before the core logic
                                             is proven

  Linking       Start with tag/keyword       Cheap to ship first version,
                overlap, upgrade to          clear upgrade path
                embeddings                   
  -----------------------------------------------------------------------

7\. Risks and Open Questions

-   Link quality: automatic linking can either under-link (missed
    connections) or over-link (noisy graph). Plan to tune this
    iteratively rather than solving it perfectly up front.

-   Approval fatigue: if every new note needs manual review, that could
    recreate the friction this project is meant to remove. Watch this in
    Phase 1 and consider batch-approval or trusted auto-approve for
    narrow note types.

-   Metadata drift: if the SQLite index and the actual vault files fall
    out of sync (e.g. a file edited directly in Obsidian), the linker\'s
    suggestions get stale. A periodic re-scan/reconcile step will be
    needed.

-   Provider switching: quality and prompt behavior can differ
    meaningfully between providers; the adapter layer should include a
    way to test the same prompt against multiple backends when swapping.

8\. Dedicated Interface

Alongside the CLI, Vaultmind gets its own interface --- separate from
both the terminal and from Obsidian itself. It runs as a real desktop
app on Windows and Linux, and the same codebase can be served as a local
web app. It is not a replacement for Obsidian\'s own view of the vault;
it\'s a second, purpose-built lens focused on the graph and the AI
conversation, while Obsidian keeps rendering the same files as it always
would.

8.1 Layout

-   Left icon rail: quiet navigation between Graph, Notes, Search, and
    Approvals --- never more than one click from any view.

-   Center: the graph itself, dominant. Nodes render as literal note
    filenames in monospace, so the graph reads as the actual file
    structure rather than an abstract diagram. A note awaiting approval
    appears directly in the graph with a distinct pending marker, in
    roughly the position it will occupy once approved.

-   Right rail: a chat panel for natural-language requests, tabbed
    against an Approvals list. New-file requests produce a file card
    (name, tags, proposed links) with Approve / Edit / Discard actions.
    Small-edit requests simply confirm once applied --- no card, no
    queue.

-   Top bar: current file path and a quiet sync indicator, keeping the
    interface honest about the fact that it\'s a lens onto real files on
    disk, not a walled-off database.

8.2 Visual Direction

Minimal, dark, technical-tool aesthetic: near-black background, a single
desaturated teal accent used sparingly (active states, links being
drawn, the AI\'s own chat turns), monospace type for anything file- or
graph-related, and a plain grotesk for prose. The intent is a tool that
feels like it belongs next to a terminal and a log viewer, not a
consumer note-taking app.

9\. Packaging: Windows and Linux, No Docker

The interface, the AI adapter, the linker, and the SQLite index all run
as native processes on the machine --- there is no container layer and
nothing to keep running in the background beyond the app itself. Docker
remains a fine option later for a headless server deployment (e.g.
running the engine on a home server so the vault can be reached from
multiple devices), but it is not part of the standalone desktop build.

9.1 Shape of the Build

-   Shell: Tauri. Tauri\'s own default backend is Rust, but it supports
    bundling and launching an external binary as a managed \"sidecar\"
    process --- this is the mechanism that lets the engine be written in
    Node.js while Tauri still produces one native app per OS.

-   Engine: Node.js. Runs as the Tauri sidecar process, handling the AI
    adapter, the linker, and all SQLite reads/writes. Packaged as a
    single executable using a Node packaging tool (e.g. pkg or Node\'s
    own single-executable-application support), so end users never need
    Node.js installed separately.

-   Interface: the same HTML/CSS/JS front end already designed, loaded
    directly inside Tauri\'s native webview --- no Chromium bundling
    required, which keeps the install size small on both platforms.

-   Data: the vault (.md files) and the SQLite index live in normal user
    directories (e.g. Documents on Windows, home directory on Linux)
    exactly as Obsidian itself would expect --- nothing is hidden inside
    a container volume.

9.2 Per-OS Output

  ------------------------------------------------------------------------
  **Platform**   **Output artifact**             **Install experience**
  -------------- ------------------------------- -------------------------
  Windows        .msi or .exe installer (via     Standard double-click
                 Tauri\'s bundler)               installer; no admin
                                                 container runtime, no WSL
                                                 requirement

  Linux          .AppImage and/or .deb (via      AppImage runs standalone
                 Tauri\'s bundler)               with no install step;
                                                 .deb integrates with
                                                 apt-based systems
  ------------------------------------------------------------------------

Tauri\'s bundler produces both targets from the same source tree in CI
(or locally, cross-compiling from Linux to Windows is the more reliable
direction if only one build machine is available). This keeps a single
codebase and a single release process for both platforms, satisfying
\"standalone on Windows and Linux\" without introducing Docker as a
runtime dependency for the end user.

9.3 Where Docker Still Fits, Optionally

If the vault is ever accessed from more than one machine, running the
Node engine inside a container on a always-on host (e.g. a home server)
is a reasonable later addition --- the desktop app would then simply
point at that host instead of a local sidecar process. This is an
optional, separate deployment path and does not change anything about
the standalone build described above.

10\. Immediate Next Steps

-   Set up the vault folder structure and a hand-written master index as
    the seed.

-   Stand up SQLite schema and populate it from the seed vault.

-   Build the CLI\'s \"add concept\" command end-to-end, even with a
    rough linker, to validate the full loop before polishing anything.

-   Scaffold the Tauri shell with the existing HTML/CSS/JS interface
    loaded as a static page, and confirm the Node sidecar process
    launches and exits cleanly on both Windows and Linux before wiring
    in real functionality.

Related: [[famfi/cybersecurity-outline]]
