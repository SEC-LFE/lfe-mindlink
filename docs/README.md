# LFE Mindlink documentation

Reading order depends on what you're doing:

| Doc | Read it when… |
|---|---|
| [`plan.md`](plan.md) | You want the original vision, scope decisions, and build phases. **Source of truth for design intent** — if code and plan disagree, that's a bug or a decision that needs surfacing, not silent drift. (Same content as `plan.docx`; written under the project's former name, "Vaultmind" — kept verbatim as the historical original.) |
| [`HANDOVER.md`](HANDOVER.md) | You're picking the project up cold: current build status per phase, what's verified vs. untested, open questions, repo-hygiene recommendations. |
| [`NEXT-STEPS.md`](NEXT-STEPS.md) | You're continuing the handover: step-by-step instructions for the things that need a real machine or a decision only you can make (desktop build, live Claude/Ollama test, repo folder rename, tooling-in-git decision). |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | You're about to change code: components, data flow, the two-tier approval rule, linker scoring, settings model, packaging shape. |
| [`API.md`](API.md) | You're calling or extending the local HTTP bridge: every route with request/response shapes. |
| [`CLI.md`](CLI.md) | You're using or extending the command line: every command with examples. |
| [`DATA.md`](DATA.md) | You need the exact on-disk formats: note frontmatter and link conventions, SQLite schema, settings.json, env vars, localStorage keys. |

Quick start and run commands live in the repo root [`README.md`](../README.md).

The one rule to internalize before touching anything: **new files always wait
in the approval queue; edits to existing files always apply immediately.**
Every feature respects that line, and nothing may blur it.
