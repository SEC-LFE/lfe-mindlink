# LFE Mindlink — HTTP API Reference

The local bridge (`engine/src/server.js`) exposed by `mindlink serve <vault>`
(default `http://127.0.0.1:7440`), the sidecar binary, and `start.sh`. All
responses are JSON. Errors come back as `{ "error": "<message>" }` with
status 400 (bad input), 404 (no such route/note), or 500 (engine error).

Security model: localhost-only, single user, no auth, CORS `*` (the Tauri
webview runs on its own origin and needs it). Never expose the port beyond
the machine.

Any `GET` request that doesn't match an API route is served from the
`interface/` directory (static files), which is how browser dev works
without Tauri.

Conventions below: `note path` means a vault-relative path like
`AI/rag-pipelines.md`. Every mutating route runs `sync()` internally first,
so results always reflect the real files on disk.

---

## Health & settings

### `GET /api/health`
`home` is the server's home directory — the interface uses it as the default
"device root" suggestion.
```json
{ "ok": true, "vault": "/abs/path/to/vault", "provider": "claude", "port": 7440, "home": "/home/me" }
```

### `GET /api/settings`
Current per-vault settings plus the active vault path.
```json
{
  "provider": "claude",
  "ollamaHost": "http://127.0.0.1:11434",
  "ollamaModel": "llama3.1",
  "claudeModel": "claude-sonnet-4-6",
  "vault": "/abs/path/to/vault"
}
```

### `POST /api/settings`
Body: any subset of `provider` (`claude|ollama|mock`), `ollamaHost`,
`ollamaModel`, `claudeModel`. Persists to `<vault>/.mindlink/settings.json`,
resets the cached adapter (next AI call uses the new config), returns the
full updated settings. Unknown providers and empty values are rejected with
400. API keys are **not** accepted here — they live in `.env`.

### `POST /api/vault`
Body: `{ "path": "/some/existing/folder" }`. Swaps the running engine to
that vault (closes the old one, syncs the new one). Refuses paths that
aren't existing directories. Lasts until the process restarts.
```json
{ "ok": true, "vault": "/some/existing/folder", "provider": "claude" }
```

---

## Reading

### `GET /api/graph`
Everything the graph view needs. Runs `sync()` first.
```json
{
  "notes":   [ { "id": 1, "path": "AI/rag-pipelines.md", "title": "RAG Pipelines", "group": "public", "tags": ["ai-security", "rag"] } ],
  "links":   [ { "source": "AI/rag-pipelines.md", "target": "Index/index.md" } ],
  "pending": [ /* approval-queue rows, same shape as GET /api/approvals */ ],
  "groups":  { /* parsed groups.md, same shape as GET /api/groups minus raw */ },
  "counts":  { "notes": 4, "links": 6, "pending": 0 },
  "folders":         [ "AI", "Concepts", "Cybersecurity/home-lab" ],
  "hiddenFolders":   [ "Journal/private-scratch" ],
  "revealedFolders": [ ".archive" ]
}
```
`folders` is every folder in the vault (vault-relative, recursive, root
excluded), independent of whether it currently has notes — the source for
the interface's folder tree and hidden-folder pickers. `hiddenFolders` /
`revealedFolders` mirror the vault-level settings (see `DATA.md` §5) — note
that **suppression itself is client-side**: this route always returns every
note regardless of `hiddenFolders`, and the interface filters what's shown
(same pattern as hidden-trait link groups). `notes` are still returned
unfiltered even for hidden folders/groups — see `POST /api/folders/hidden`
below for how to actually hide one.

### `GET /api/note?path=<note path>`
Raw file content. 404 if the note doesn't exist or the path escapes the vault.
```json
{ "path": "AI/rag-pipelines.md", "content": "---\ntitle: ...\n---\n# ..." }
```

### `GET /api/search?q=<text>&hidden=<0|1>`
Full-text search over actual file content (not the index), scored:
title +5, path +3, tag +3, +1 per matching line (up to 3 snippet lines
returned per note). Empty query → `[]`.

`hidden` (optional, default `1`) controls whether notes in groups carrying the
`hidden` trait are suppressed: `hidden=1` (default) omits them, `hidden=0`
includes them. This mirrors the folder-level `hiddenFolders` suppression model
(the route returns every note regardless; the interface filters what's shown).
```json
[
  {
    "path": "Cybersecurity/home-lab.md",
    "title": "Home Lab",
    "tags": ["cybersecurity", "home-lab"],
    "score": 1,
    "matches": [ { "line": 9, "text": "ELK, Wazuh, Sysmon, Snort, and Osquery setup notes." } ]
  }
]
```

---

## Folders — hiding & revealing

Two independent, orthogonal concepts, both vault-relative folder paths,
recursive (a folder covers its whole subtree): **hiding** an already-indexed
folder from view (suppression, matches hidden-trait link groups), and
**revealing** a normally-invisible dot/system folder so it gets indexed at
all (see `DATA.md` §1 and §5). Neither has a CLI equivalent yet — `mindlink
config <vault>` prints both arrays read-only, alongside the string settings.

### `POST /api/folders/hidden`
Body: `{ "hiddenFolders": ["Journal/private-scratch"] }` — the **full**
replacement list (not a delta), vault-level, shared via
`.mindlink/settings.json`. Suppression itself happens client-side (see
`GET /api/graph` above) — this just persists which paths are on the list.
```json
{ "hiddenFolders": ["Journal/private-scratch"] }
```

### `POST /api/folders/revealed`
Body: `{ "revealedFolders": [".archive"] }` — full replacement list. Persists
to settings.json **and re-syncs immediately**, so revealed folders' notes
are indexed (and un-revealing removes them from the index) in the same
response cycle.
```json
{ "revealedFolders": [".archive"] }
```

### `GET /api/folders/hidden-candidates`
Explicit, opt-in scan (`Engine.listHiddenCandidates()`) for folders normally
invisible to every other walk: dot-folders everywhere, plus real
Windows-hidden folders (checked via `dir /a:h`, shells out per directory —
this is the only route that pays that cost, and only when called). Never
run implicitly. Feeds the Settings panel's "Scan for hidden folders" picker.
```json
{ "candidates": [".archive", ".obsidian"] }
```

---

## Index maintenance

### `POST /api/sync`
Reconcile index against the files (files win), then apply the vault's
`linkmap.md` rules (deterministic word → note inline links, no AI —
see `CLI.md` `linkmap`). `linkmap` is how many notes got new inline links
this pass (0 at steady state).
```json
{ "notes": 4, "links": 6, "removed": 0, "linkmap": 0 }
```

### `POST /api/embed`
Compute/refresh semantic embeddings for any note whose content changed since
last embedding. First-ever call downloads the model (~90MB); slow once, then
cached.
```json
{ "updated": 2, "total": 4 }
```

### `POST /api/index-folders`
Generate/refresh an `index.md` in every non-empty folder (see `CLI.md`
`index-folders` for the exact rules — new indexes queue for approval,
previously generated ones are rewritten in place, hand-written ones are
never touched). No body. Deterministic, no AI call.
```json
{
  "folders": 5,
  "queued":  ["index.md", "Media/index.md"],
  "updated": ["Docs/Work/index.md"],
  "skipped": ["Docs/index.md"],
  "removed": ["app/api/loans/[id]/index.md"],
  "errors":  []
}
```
`removed` lists previously generated indexes deleted because their paths
can't be expressed in wikilink syntax (`[ ] # | ^`) — see `CLI.md`.

---

## Creating notes (always queued — two-tier rule)

### `POST /api/chat`
Body: `{ "message": "..." }`. Intent-routed to add / edit / plain reply.
Response is one of:
```json
{ "type": "queued", "item": { /* same shape as POST /api/add */ } }
{ "type": "edited", "path": "...", "before": "...", "after": "...", "changed": true }
{ "type": "reply",  "reply": "..." }
```

### `POST /api/add`
Body: `{ "description": "what to write about" }`. Drafts via the AI adapter,
proposes links, queues. **Writes nothing.**
```json
{
  "id": 7,
  "path": "Concepts/some-note.md",
  "title": "Some Note",
  "tags": ["tag-a", "tag-b"],
  "links": [ { "path": "AI/rag-pipelines.md", "title": "RAG Pipelines", "score": 8, "reasons": ["shared tags: rag", "semantic similarity: 47%"] } ],
  "content": "---\ntitle: ...\n---\n...",
  "reason": "what to write about"
}
```

### `POST /api/ingest`
Body: `{ "path": "/abs/path/to/file-or-folder" }`. **Starts a background
job** (one at a time — 409 if a batch is already running) that runs each
`.txt`/`.md`/`.pdf`/`.docx` file through extract → summarize → link → queue.
Returns immediately:
```json
{ "started": true, "source": "/abs/path" }
```
Poll `GET /api/ingest/status` for progress and the final result. Other
extensions, corrupt PDFs, and image-only PDFs (no OCR) are reported in the
result's `errors`, they never abort the batch. Sources over 15,000
characters are truncated before summarization. Ingested drafts carry a
`source:` frontmatter key and a `reason` of `Ingested from: <abs path>`.

### `GET /api/ingest/status`
State of the current/last ingest job (`{ "idle": true }` if none yet):
```json
{
  "source": "/abs/path",
  "total": 3,
  "done": 2,
  "current": "/abs/path/file2.pdf",
  "finished": false,
  "result": null,
  "error": null
}
```
When `finished` is true, `result` is `{ queued: [...], errors: [...] }`
(the same shapes the old synchronous response had), or `error` holds the
message if the whole batch failed to start (e.g. nonexistent path).
```json
{
  "queued": [ { /* POST /api/add shape */ "source": "/abs/path/old-notes.txt" } ],
  "errors": [ { "path": "/abs/path/scan.pdf", "error": "Ingestion currently supports .txt and .md only …" } ]
}
```

---

## The approval queue

### `GET /api/approvals`
Pending drafts, newest first. JSON columns are already hydrated:
```json
[
  {
    "id": 7,
    "proposed_path": "Concepts/some-note.md",
    "proposed_title": "Some Note",
    "proposed_content": "---\n…",
    "proposed_tags": ["tag-a"],
    "proposed_links": ["AI/rag-pipelines.md"],
    "reason": "what the user asked for",
    "created_at": "2026-07-05T10:55:23.838Z",
    "status": "pending"
  }
]
```

### `POST /api/approvals/:id/approve`
Writes the file (adding a `## Related` section for its links), indexes it,
appends reciprocal backlinks to each linked note, adds it to the master
index. 500 with an explanatory error if the entry isn't `pending`.
```json
{ "path": "Concepts/some-note.md", "title": "Some Note", "links": ["AI/rag-pipelines.md"] }
```

### `POST /api/approvals/:id/discard`
Marks the entry discarded. Nothing was ever written.
```json
{ "id": 7, "path": "Concepts/some-note.md" }
```

### `POST /api/approvals/:id/update`
Body: `{ "content": "full revised draft markdown" }`. Revises a
still-pending draft **in the queue only** — disk is untouched until approve.
Title/tags are re-parsed from the new frontmatter. Returns the updated queue
row.

### `POST /api/approvals/batch`
Body: `{ "ids": [1, 2, 3], "action": "approve" | "discard" }`. One failing
id doesn't abort the rest.
```json
{ "approved": [ { "path": "…", "title": "…", "links": [] } ], "errors": [ { "id": 3, "error": "Entry #3 is already 'discarded'" } ] }
```
(`discard` action returns `discarded` instead of `approved`.)

---

## Editing existing notes (always immediate — two-tier rule)

### `POST /api/edit`
Body: `{ "path": "<note path>", "instruction": "what to change", "allowPrivate": false }`.
The AI rewrites the file per the instruction; written directly if changed.
If the note's link group carries the `ai-restricted` trait (private/hidden,
see `/api/groups`), the call returns **403** with `code:
"AI_CONSENT_REQUIRED"` unless `allowPrivate: true` is sent — consent is
per-call, never remembered.
```json
{ "path": "AI/rag-pipelines.md", "before": "…", "after": "…", "changed": true }
```

### `POST /api/note/save`
Body: `{ "path": "<note path>", "content": "full new file content" }`.
Manual raw save from the interface's editor. Refuses nonexistent paths
(new files must go through the queue) and empty content.
```json
{ "path": "AI/rag-pipelines.md", "changed": true }
```

### `POST /api/tags`
Body: `{ "path": "<note path>", "tags": ["tag", "…"] }`. Replaces the note's
full tag list (normalized: lowercased, `#` stripped, deduped). Rewrites only
the `tags:` frontmatter entry, preserving the rest of the block verbatim;
creates a frontmatter block if the note has none. Existing files only —
immediate, no queue.
```json
{ "path": "Cybersecurity/home-lab.md", "tags": ["cybersecurity", "lab"], "changed": true }
```

### `POST /api/autolink`
Body: `{ "path": "<note path>" }`. Wikipedia-style inline linking for an
existing note (see `CLI.md` `autolink` for the exact rules). Immediate.
```json
{ "path": "Concepts/zero-trust.md", "linked": [ { "term": "AI", "path": "AI/index.md" } ], "changed": true }
```

### `POST /api/link`
Body: `{ "source": "<note path>", "target": "<note path>" }`. Appends
`[[wikilinks]]` to both files' `Related:` lines (created if absent), then
syncs so the edge appears in the graph. Both notes must exist; self-links
are refused. Link-group rules are enforced per direction: a fully forbidden
pair is a 500 with a clear error, a one-way-allowed pair writes only that
direction and returns `partial: true`.
```json
{ "source": "AI/rag-pipelines.md", "target": "Projects/finance-app.md",
  "sourceGroup": "public", "targetGroup": "public",
  "directions": { "forward": true, "backward": true }, "partial": false }
```

## Link groups (`groups.md`)

Notes belong to a group (`public` default, `private`, `hidden`, or custom);
`groups.md` at the vault root maps folders to default groups (a note's own
`group:` frontmatter wins) and defines which groups may link to which. The
rules bind every link-creation path — manual `/api/link`, `/api/autolink`,
the linkmap pass, AI-proposed links, and `approve()` inlining. Traits:
`ai-restricted` notes never appear in AI prompt context and their content
needs per-call consent (`/api/edit` `allowPrivate`); `hidden` notes are
additionally filtered out of the interface behind a session-only toggle.

### `GET /api/groups`
Raw file (a template when the file doesn't exist yet), the parsed view, and
the violations report: links that already exist in the files but the current
rules would forbid creating (e.g. a note linked while public, later moved to
a private group). Report-only — rules gate creation, they never strip links
from files. Config files (`linkmap.md`, `groups.md`) are excluded as
violation sources; the master index is not.
```json
{ "file": "groups.md", "exists": true, "raw": "…",
  "groups": { "public": [], "private": ["ai-restricted"], "hidden": ["ai-restricted", "hidden"] },
  "folderDefaults": [ { "folder": "Journal", "group": "private" } ],
  "rules": { "private": ["private", "public"] },
  "violations": [ { "source": "Public/beta.md", "sourceGroup": "public",
                    "target": "Journal/diary.md", "targetGroup": "private" } ] }
```

### `POST /api/groups`
Body: `{ "content": "<full groups.md content>" }`. Writes the file (created
on first save — vault config, not a note, so no approval queue), then syncs
so every note's group is re-resolved. Returns the same shape as GET.


### `POST /api/groups/config`
Body: the **structured** form the interface's visual groups editor produces
(the same shape `GET /api/groups` returns under `groups` / `folderDefaults` /
`rules`, minus `file` / `exists` / `raw` / `violations`). Serialized to the
same `groups.md` the raw editor writes (the file stays authoritative), then
synced so every note's group is re-resolved.
```json
{ "groups": { "public": [] }, "folderDefaults": [ { "folder": "Journal", "group": "private" } ], "rules": { "private": ["private", "public"] } }
```
Returns the same shape as `GET /api/groups` (incl. the regenerated `raw` and
`violations`).

### `POST /api/folder/group`
Set a whole folder's default group (upserts its folder default in
`groups.md`); an empty `group` removes the default. Subfolders inherit
(deepest match wins); per-note `group:` frontmatter still wins — notes
carrying a different override are returned in `overrides`. `clearOverrides`
strips those lines.
```json
{ "folder": "Journal", "group": "private", "overrides": [], "cleared": false }
```

### `POST /api/note/group`
Set a single note's `group:` frontmatter (or clear it with an empty
`group`). Refuses paths that escape the vault or don't exist. Re-syncs so
the graph reflects the new group.
```json
{ "path": "Journal/diary.md", "group": "private", "fmGroup": "private", "changed": true }
```
