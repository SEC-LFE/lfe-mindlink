# ADR 001 — NoteMutation envelope + ctx seam repair

- **Status:** accepted (2026-07-19)
- **Source:** architecture review `local://architecture-review-2026-07-19.html`, Candidate #1 (Strong)
- **Supersedes:** the duplicated guard/mutate/sync envelope scattered across `NoteEdit`, `Groups`, `Reset` (and the latent escape-guard gap on the AI paths).

## Context

Before this ADR, every method that mutates an *existing* note re-implemented a
three-step contract inline:

1. assert the resolved absolute path stays inside the vault,
2. assert the file exists (`fs.existsSync`),
3. perform the mutation, then `this.ctx.sync()`.

The escape guard (`abs.startsWith(vaultPath)`) was copy-pasted in
`noteEdit.saveNote` / `noteEdit.setTags` / `groupsController.setGroup` /
`vault.setFrontmatterField` / `reset.absInside` — and the five copies used two
*inconsistent* formulations. Worse, `editNote` and `autolinkNote` did a
pre-`sync()` but **omitted the escape guard entirely**, leaving the AI-driven
paths exposed to path traversal.

Separately, two controllers reached through `ctx.engine` internals:
`noteEdit` called `ctx.engine.noteGroup(...)`, and `settingsController` set
`ctx.engine._adapter = null`. The `ctx` facade exists precisely so controllers
never touch `Engine` state directly; these were leaks.

## Decision

### 1. One deep module owns the envelope

New file `engine/src/core/noteMutation.js` exports a standalone function:

```js
export function absInsideVault(vaultPath, relPath) // boolean
export function mutateExisting(ctx, relPath, mutator, opts) // runs guard → mutator → sync
```

`mutateExisting(ctx, relPath, mutator, { requireNonEmpty = false } = {})`:
- computes `abs = path.join(vaultPath, relPath)`,
- throws `"Path escapes the vault: <relPath>"` unless `absInsideVault` holds,
- throws `"No such note in vault: <relPath>"` unless `fs.existsSync(abs)`,
- (when `requireNonEmpty`) throws on empty/whitespace-only content — the
  `saveNote` "refusing to save empty content" rule,
- calls `mutator({ abs, relPath, vaultPath })`,
- if the mutator's return value has `changed !== false`, calls `ctx.sync()`,
- returns the mutator's return value.

The mutator owns the actual file write and returns `{ changed }` (or any
object; the envelope only inspects `.changed`). Callers that need
*reconcile-on-read* (the AI paths) call `ctx.sync()` **themselves, before**
`mutateExisting` — the envelope owns only the post-mutation sync, matching the
existing `editNote`/`autolinkNote` "sync first, then again after" shape.

### 2. Escape guard uses the stricter semantics

Adopt `reset.js`'s `absInside` formulation as the single source:

```js
abs !== vaultPath && !abs.startsWith(vaultPath + path.sep)
```

This rejects the vault root itself (`relPath === ""`) and is path-separator
safe. All previous looser `abs.startsWith(vaultPath)` copies are deleted;
`reset.js` imports `absInsideVault` instead of defining its own.

### 3. Seam repair is in-scope

The `ctx` facade gains two methods so no controller reaches into `ctx.engine`:

- `ctx.noteGroup(relPath)` → `engine.noteGroup(relPath)` (already exists on Engine).
- `ctx.invalidateAdapter()` → drops the cached adapter (`engine._adapter = null`)
  so the next AI call picks up new provider/config. `settingsController.updateSettings`
  calls this instead of `this.ctx.engine._adapter = null`.

`ctx.engine` remains on the facade for Engine-internal delegation, but no
controller should reference it for group resolution or adapter invalidation.

### 4. Mutation announcements (Q1, from research memo)

`mutateExisting` now emits a `note-changed` event through the `ctx` facade after a
successful, non-no-op mutation (skipped when the mutator returns `changed === false`).
The `ctx` facade mixes in a Node `EventEmitter` and exposes `on` / `off` / `emit`, so
listeners (a future live UI push over the HTTP bridge, an undo stack, a reactive
indexer) can react instead of polling. See `docs/research-graphify-architecture.md`.

The HTTP bridge (`engine/src/server.js`) currently polls, so no UI push exists yet —
this is the **seam** the push channel will subscribe to. Snapshot-based undo (storing
`{path, beforeContent}` before the mutator) is a deliberate follow-up, not part of this
envelope; the event payload is currently `{ path }` only.

## Consequences

- The path-escape + exists contract lives in exactly one module, fixed once;
  the AI paths (`editNote`, `autolinkNote`) now get the escape guard they
  previously lacked.
- One interface (`mutateExisting`) guards 6 mutation call sites + the reset
  allow-set.
- `ctx.engine` reachbacks for group/adapter are removed; the facade owns the seam.
- `link-realization` block (`buildLinkTerms → filterLinkableTerms →
  buildPathGroupMap → inlineLinkBody`) is **explicitly deferred** — it is shared
  by `autolinkNote` and `approvalQueue` but surrounded by different logic; tracked
  as a follow-up, not part of this envelope.

## Out of scope / follow-ups

- Candidate #2 (`vault.js` split into walk/noteIO/wikilink/frontmatter).
- Candidate #3 (`index.html` + `classic.html` app.js extraction).
- Link-realization block consolidation.
