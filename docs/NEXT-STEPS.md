# Next steps to finish the handover

Everything that could be done inside this WSL2 dev environment is done: the
Vaultmind → LFE Mindlink rename, repo hygiene (`git init` + first commit,
`:Zone.Identifier` cleanup, `CLAUDE_CODE_PROMPT.md` moved into `docs/`), and
manual engine-level verification (mock adapter, CLI, HTTP API curl-tested,
and a headless-browser UI pass with Playwright — see `HANDOVER.md` §5). Note:
this was ad-hoc verification, **not** an automated test suite — the
`engine` package wires a `test` script but has no `*.test.js` yet (tracked as
issue #11).

Four things are left, and all four need either your real machine, your API
key, or a decision only you can make. This doc is the checklist for each.

---

## 1. Build the desktop app

**Why it's blocked here:** this WSL2 environment has no Rust toolchain and
no `webkit2gtk` dev libraries, so `src-tauri/src/main.rs` has been written
and reviewed against the Tauri 2 / tauri-plugin-shell 2 APIs but has never
actually compiled.

**Do this on your own machine** (Linux, macOS, or Windows — wherever you'll
actually run the app):

1. Install prerequisites for your OS from the official Tauri guide:
   `https://tauri.app/start/prerequisites/` — this gets you Rust (via
   `rustup`) plus the OS-specific webview dependencies (`webkit2gtk` on
   Linux, Xcode command line tools on macOS, WebView2 on Windows, which
   ships with Windows 10/11 by default).
2. Clone or copy this repo to that machine (see step 3 below about the
   folder name), then from the repo root:
   ```bash
   npm install
   npm run tauri:dev
   ```
   This should open a window, spawn the packaged `mindlink-engine` sidecar
   binary (`src-tauri/binaries/mindlink-engine-*`), and load the interface.
   Watch the terminal — the Rust shell forwards engine stdout/stderr
   prefixed `[engine]`.
3. **What to check specifically**, since none of this has been verified:
   - Window opens with title "LFE Mindlink" (not the old name).
   - The sidecar spawns without a "binary not found" error — this
     validates the `externalBin: ["binaries/mindlink-engine"]` /
     `.sidecar("mindlink-engine")` rename actually lines up on your OS. The
     Linux binary was rebuilt in this session; **Windows/macOS binaries
     were not** — see the cross-platform note below.
   - The vault the app opens defaults to `./vault` (dev mode) or
     `~/Mindlink/vault` (a production build) — confirm via the Settings
     panel or by checking `GET /api/health`'s `vault` field.
4. Once `tauri:dev` works, try a real packaged build:
   ```bash
   npm run tauri:build
   ```
   This produces an installer/bundle per `tauri.conf.json`'s `bundle.targets`
   (`msi`, `nsis` on Windows; `appimage`, `deb` on Linux; macOS isn't in that
   list yet — add `"app"` and/or `"dmg"` to `targets` if you're building on
   macOS). Confirm the produced binary/installer is actually named after
   "LFE Mindlink" / `lfe-mindlink`, not "Vaultmind".

**Cross-platform binary note:** `engine/scripts/package-engine.mjs` only
packages a sidecar binary for the OS it runs on. The Linux one
(`mindlink-engine-x86_64-unknown-linux-gnu`) was rebuilt in this session.
If you're building on Windows or macOS, run
`npm run engine:build` (which calls that same script) *on that machine*
first — it'll cross-compile the JS bundle fine, but `better_sqlite3.node`
is a native addon and the script will print a warning telling you to
supply a matching prebuilt one from better-sqlite3's GitHub releases if
you're not building on the host platform.

---

## 2. Run one real request against Claude

**Why it's blocked here:** no `ANTHROPIC_API_KEY` exists in this
environment, so `ClaudeAdapter` has never actually been called — only the
deterministic mock adapter has been exercised end-to-end.

1. Get an API key from `https://console.anthropic.com/` if you don't
   have one.
2. In the repo root:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and set `ANTHROPIC_API_KEY=sk-ant-...` (real key). Leave
   `MINDLINK_PROVIDER` unset/commented — `claude` is the default.
3. Run it:
   ```bash
   ./start.sh
   ```
   This installs deps on first run, indexes `./vault`, starts the engine on
   `:7440`, and opens the interface in your browser.
4. **What to actually test** (don't just confirm the server starts):
   - In the chat panel, ask it to draft or edit a note — e.g. "add a note
     about X" or "expand on Y in `vault/AI/rag-pipelines.md`". Confirm you
     get a real, coherent AI response (not a mock/canned one) and that a
     draft lands in the approval queue.
   - Approve the draft and confirm the file is written correctly, with
     wikilinks and tags as expected.
   - If you have a "private"-grouped note, try editing it and confirm the
     consent flow (`consentCard` in the UI) actually fires and works.
5. **Optional — also test Ollama** if you use it: set
   `MINDLINK_PROVIDER=ollama` in `.env` (or via the Settings panel) with a
   real Ollama instance running locally. This has also only been tested
   against a stubbed response so far.

---

## 3. Rename the repo folder

The repo itself still lives at `~/vaultmind-starter` — I can't rename this
from inside a session that's running out of that directory. From a regular
terminal (not this session):

```bash
mv ~/vaultmind-starter ~/lfe-mindlink
cd ~/lfe-mindlink
git status   # confirm the repo still looks intact after the move
```

Since the git repo is entirely local (no remote configured yet), moving the
folder is safe and doesn't affect history. If you start a fresh Claude Code
session afterward, point it at `~/lfe-mindlink`.

If you ever push this to GitHub/GitLab, do that *after* the rename so the
remote repo name matches too (e.g. `lfe-mindlink` instead of
`vaultmind-starter`).

---

## 4. Decide on the `.claude/` / `.agents/` / `.opencode/` exclusion

The first commit excluded these directories via `.gitignore`:

```
.claude/
.agents/
.opencode/
.impeccable/
skills-lock.json
```

That's ~5MB / 201 files of vendored AI-assistant tooling and skill state
(Claude Code skills, the impeccable design-hook cache, etc.) — not
application source. I treated it like `node_modules/`: regenerable
tooling state, not something worth tracking. That was a judgment call, not
a certainty about what you want.

**If you'd rather have it version-controlled** (e.g. so hooks/skills travel
with the repo for teammates), reverse it:

```bash
# remove the relevant lines from .gitignore, then:
git add .claude .agents .opencode .impeccable skills-lock.json
git commit -m "Track local AI-assistant tooling state"
```

You may want to keep `.claude/settings.local.json` specifically ignored
even if you track the rest — "local" in the filename is Claude Code's own
convention for machine-specific overrides that shouldn't be shared.

**No action needed** if you're fine with the current exclusion — nothing
is broken either way; it only affects whether that tooling state is backed
up in git history.

---

## Quick reference: what's already done vs. what needs you

| Item | Status |
|---|---|
| Vaultmind → LFE Mindlink rename (code, env vars, data dir, docs) | ✅ Done, verified |
| `.vaultmind/` → `.mindlink/` auto-migration | ✅ Done, verified |
| `git init` + first commit | ✅ Done |
| `:Zone.Identifier` cleanup | ✅ Done |
| `CLAUDE_CODE_PROMPT.md` moved into `docs/` | ✅ Done |
| Folder-index files refreshed to new marker | ✅ Done |
| Tauri desktop build (`tauri:dev` / `tauri:build`) | ⬜ Needs your machine — §1 |
| Live Claude API call | ⬜ Needs your API key — §2 |
| Live Ollama call | ⬜ Needs a running Ollama instance — §2 |
| Repo folder rename | ⬜ Needs to run outside this session — §3 |
| `.claude/`/`.agents/`/`.opencode/` tracked in git or not | ⬜ Your call — §4 |
