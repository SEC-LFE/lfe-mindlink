# Product

## Register

product

## Users

One user: the owner. A technically fluent person (comfortable with a terminal, Obsidian, and a CLI) working with their own knowledge vault on their own machine. plan.md states it plainly: "Personal tool. No multi-user, sync, or collaboration concerns." Context of use: sitting at a desk next to a terminal and a log viewer, often at night, moving between writing notes in Obsidian, asking the AI to draft/link/ingest, and reviewing what it proposes. The primary job on any screen is one of: see the shape of the vault (graph), find a note (search/notes), review and approve AI-proposed files (approvals), or converse with the engine (chat).

## Product Purpose

LFE Mindlink (formerly Vaultmind) is an AI-assisted, self-linking knowledge vault built on Obsidian-compatible plain `.md` files. The engine drafts notes, proposes wikilinks, ingests external files, and keeps a SQLite index reconciled with what's actually on disk — files always win. Success looks like: the vault grows and stays densely, correctly linked with minimal manual effort, and the user never loses trust that the interface is "a lens onto real files on disk, not a walled-off database" (plan.md §8).

The load-bearing trust mechanism is the two-tier approval model: anything that creates a new file waits in a visible queue; edits to existing files apply immediately. The UI must always keep that distinction legible.

## Brand Personality

Precise · quiet · trustworthy.

The interface is an instrument panel: every readout is monospace, every light means something, nothing is decorative. It should feel like a tool that belongs next to a terminal and a log viewer (plan.md §8.2) — calm confidence, not spectacle. The AI is a competent assistant whose work is always inspectable, never a magic box.

The identity has two switchable expressions plus a light mode:
- **Dark (canonical)**: the original minimal, near-black, desaturated-teal technical-tool aesthetic.
- **Deep Field (evolved)**: the same DNA grown more atmospheric — richer blue-black depth, a luminous aurora-teal accent, the graph as a night-sky instrument. Same type, same restraint; more atmosphere.
Both are first-class; the user switches in Settings. New UI work must look correct in dark, deep, and light.

## Anti-references

- **Consumer note-taking apps** (plan.md's own words: "not a consumer note-taking app") — no friendly rounded pastel cards, no emoji-forward empty states, no onboarding confetti.
- **Generic SaaS dashboard chrome** — no hero metrics, no gradient CTAs, no marketing tone inside the tool.
- **Magic-AI theatrics** — no sparkle icons everywhere, no unexplained auto-actions; every AI effect on disk is visible and reviewable.
- **Over-decorated dark modes** — no purple-gradient/neon/glassmorphism-by-default styling. Glow and blur are allowed only where they mean something (Deep Field's active states), never as wallpaper.

## Design Principles

1. **The interface is honest about the disk.** File paths, sync state, and pending-vs-applied status are always visible. Never hide what the engine did or is about to do.
2. **Approval is sacred.** The new-file-queues / edits-apply-immediately distinction must stay visually unmistakable (pending = dashed + warn color, everywhere).
3. **Quiet and precise controls.** Controls stay near-invisible until needed; state is shown by hairlines and accent tints, never heavy fills. The accent is spent on state, links, and the AI's own turns — ≤10% of any screen.
4. **Monospace for facts, grotesk for prose.** Anything file-, path-, graph-, or state-related is JetBrains Mono; running text is Inter. This boundary is the typography system.
5. **Density is a feature.** The user is an expert operating their own tool; prefer dense, scannable readouts over whitespace theater.

## Accessibility & Inclusion

WCAG AA baseline: ≥4.5:1 contrast for body text (≥3:1 for large text) in **all three themes**, visible focus states, keyboard-reachable controls. Any animation added gets a `prefers-reduced-motion: reduce` alternative. Color is never the only carrier of state (pending nodes are dashed *and* warn-colored, dead wikilinks are dimmed *and* non-interactive).
