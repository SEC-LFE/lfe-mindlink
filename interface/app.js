// app.js — the shared frontend shell for lfe-mindlink (issue #9 follow-up).
//
// Both interface frontends (index.html — 3D cloud, classic.html — 2D graph)
// previously inlined ~80% of the same app logic: the Tauri api() bridge, the
// `state` object, the reader/chat/approvals/tag-editor, the hidden-group +
// hidden-folder visibility toggle, and the bootstrap/poll loop. This module is
// the single source of truth for all of that view-agnostic logic. Each HTML
// page loads mindlink-ui.js (layout/wikilink/visibility primitives) and then
// this module, and keeps ONLY its own renderer (3D cloud vs 2D graph) plus a
// handful of view hooks passed to initApp().
//
// It is an ES module: `<script type="module">import { … } from "./app.js";</script>`.
// It reads the global `MindlinkUI` (from mindlink-ui.js, loaded just before it)
// at call time, so it works over HTTP, in the Tauri webview, and from file://.

import { buildGraphModel } from "./graphModel.js";

// When served over plain HTTP the engine is whatever origin served us (any
// port). Inside the Tauri webview (tauri://localhost, http://tauri.localhost)
// or when opened as a file, fall back to the sidecar's default address.
const servedByEngine =
  location.protocol.startsWith("http") && !location.hostname.endsWith("tauri.localhost");
const API = servedByEngine ? "" : "http://127.0.0.1:7440";

const $ = (id) => document.getElementById(id);

// HTML-escape for any vault-derived string (paths, tags, settings values)
// interpolated into innerHTML — file names arrive via ingestion and can
// contain anything. Escapes quotes too, so it's safe in attribute position.
const escHtml = (s) => String(s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Wire click + keyboard activation. Non-<button> elements get role=button,
 *  a tab stop, and Enter/Space handling so every control is keyboard-usable. */
function act(el, fn) {
  el.addEventListener("click", fn);
  if (el.tagName !== "BUTTON") {
    el.tabIndex = 0;
    if (!el.getAttribute("role")) el.setAttribute("role", "button");
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(e); }
    });
  }
}

// Unified state. Superset of what either frontend used so both views import
// the same object (classic used a subset; index added stage/dock/filter/etc.).
const state = {
  rawGraph: null, graph: null, approvals: [],
  selected: null, positions: new Map(), offlineNotified: false,
  selectedApprovals: new Set(),
  stage: "graph", dock: "chat", mode: "work", expOpen: null,
  filter: { folder: null, tag: null, group: null },
  panelMode: null,
  // Unified graph model from buildGraphModel (nodes/edges/isVisible).
  model: { nodes: [], edges: [], isVisible: () => false },
  // Issue #18 / #26: signature of the last node/edge set we laid out,
  // so an unchanged graph (idle poll / visibility catch-up) skips re-layout.
  layoutSig: null,

  unlinked: [],
};

async function api(path, opts) {
  const res = await fetch(API + path, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// ------------------------------------------------------------- hidden groups
// Hidden-group reveal is DELIBERATELY session-only (plain variable, not
// localStorage): every launch starts with hidden notes hidden again.
let showHidden = false;

// Hidden-group set is now owned by the shared mindlink-ui module (issue #9).
function hiddenGroupSet(graph) { return MindlinkUI.hiddenGroupSet(graph); }

/** May a note in group `src` contain a link to one in `dst`? (mirrors engine) */
function canLinkGroups(src, dst) {
  if (src === dst) return true;
  const rule = state.rawGraph?.groups?.rules?.[src];
  if (rule) return rule.includes("*") || rule.includes(dst);
  return dst === "public";
}

function groupOfNote(relPath) {
  return (state.rawGraph?.notes ?? []).find((n) => n.path === relPath)?.group ?? "public";
}

// ------------------------------------------------------------- hidden folders
// Vault-level hides (.mindlink/settings.json, travels with the vault) union
// with this device's own local-only additions (localStorage, purely
// additive — see the "hidden folders" settings panel). Hiding is recursive:
// a hidden folder's whole subtree goes with it.
const LOCAL_HIDDEN_KEY = "vm-hidden-folders-local";

function localHiddenFolders() {
  try {
    const list = JSON.parse(localStorage.getItem(LOCAL_HIDDEN_KEY) || "[]");
    return Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}
function setLocalHiddenFolders(list) {
  localStorage.setItem(LOCAL_HIDDEN_KEY, JSON.stringify([...new Set(list)]));
}

function allHiddenFolders() {
  return new Set([...(state.rawGraph?.hiddenFolders ?? []), ...localHiddenFolders()]);
}

// Hidden-folder check now owned by the shared mindlink-ui module (issue #9).
function isUnderHiddenFolder(notePath, hiddenSet) {
  return MindlinkUI.isUnderHiddenFolder(notePath, hiddenSet);
}

/** state.graph = state.rawGraph minus hidden-group + hidden-folder notes
 *  (unless revealed). The visibility rule now lives in the shared
 *  mindlink-ui module (issue #9); this keeps the UI toggle + button and also
 *  populates the unified `state.model` via buildGraphModel so both renderers
 *  consume one filtered node/edge set (issue #9 "leaky filtering" fix). */
function applyHiddenFilter() {
  const raw = state.rawGraph;
  if (!raw) return;
  const hidden = hiddenGroupSet(raw);
  const hiddenFolders = [...(raw.hiddenFolders ?? []), ...localHiddenFolders()];
  const vis = MindlinkUI.applyVisibility(raw, { showHidden, hiddenFolders });
  const hiddenCount = raw.notes.length - vis.notes.length;
  state.graph = vis;
  const revealed = showHidden ? hiddenFolders : [];
  state.model = buildGraphModel(raw.notes, raw.links, {
    hiddenGroupSet: showHidden ? new Set() : hidden,
    hiddenFolders,
    revealedFolders: revealed,
    filter: state.filter,
  });
  const btn = $("hiddenToggle");
  if (btn) {
    btn.style.display = hiddenCount ? "" : "none";
    btn.classList.toggle("on", showHidden);
    btn.setAttribute("aria-pressed", String(showHidden));
    btn.textContent = showHidden ? `◉ ${hiddenCount} hidden shown` : `◎ ${hiddenCount} hidden`;
  }
}

let viewHooks = { render: () => {}, renderNote: () => {}, onEdited: () => {}, groupChip: null };

function toggleHidden() {
  showHidden = !showHidden;
  applyHiddenFilter();
  viewHooks.render?.();
}

// ------------------------------------------------------------- refresh loop
let lastRefreshSig = "";
let consecutiveFailures = 0;
const OFFLINE_THRESHOLD = 3;
async function refresh() {
  try {
    const [graph, approvals] = await Promise.all([api("/api/graph"), api("/api/approvals")]);
    const sig = JSON.stringify(graph) + "\n" + JSON.stringify(approvals) + "\n" + showHidden;
    $("syncIndicator").classList.remove("offline");
    $("syncText").textContent = `${graph.counts.notes} notes · synced`;
    const banner = $("offlineBanner");
    if (banner) banner.classList.remove("on");
    state.offlineNotified = false;
    consecutiveFailures = 0;

    if (sig === lastRefreshSig) return;
    lastRefreshSig = sig;
    state.rawGraph = graph;
    applyHiddenFilter();
    state.approvals = approvals;
    viewHooks.render?.();

    try {
      const { items } = await api("/api/unlinked");
      state.unlinked = Array.isArray(items) ? items : [];
    } catch {
      state.unlinked = [];
    }

  } catch (err) {
    consecutiveFailures++;
    const isOffline = consecutiveFailures >= OFFLINE_THRESHOLD;
    if (isOffline) {
      $("syncIndicator").classList.add("offline");
      $("syncText").textContent = "engine offline";
      const banner = $("offlineBanner");
      if (banner) banner.classList.add("on");
    }
    if (isOffline && !state.offlineNotified) {
      state.offlineNotified = true;
      addMsg("assistant",
        `Can't reach the engine at ${API || location.origin}. Start it with ./start.sh (or: node engine/src/cli.js serve <vault>), then this page will reconnect on its own.`, true);
    }
  }
}

// ------------------------------------------------------------- approvals UI

function fileCard(item, { inChat = false } = {}) {
  const card = document.createElement("div");
  card.className = "filecard";
  const links = item.proposed_links.map((p) => `links → ${escHtml(p)}`).join("<br>");
  const checkbox = inChat ? "" : `<input type="checkbox" class="fsel" aria-label="select ${escHtml(item.proposed_path)}" ${state.selectedApprovals.has(item.id) ? "checked" : ""}>`;
  card.innerHTML = `
    <div class="fname">${checkbox}${escHtml(item.proposed_path)}</div>
    <div class="fmeta">
      tags: ${item.proposed_tags.map((t) => "#" + escHtml(t)).join(" ") || "(none)"}<br>
      ${links || "no links proposed"}
    </div>
    <div class="actions">
      <button class="view">View</button>
      <button class="approve">Approve</button>
      <button class="edit">Edit</button>
      <button class="discard">Discard</button>
    </div>`;
  // "View": read the full draft before deciding — renders the proposed
  // content (which is exactly what approve() would write, minus the
  // ## Related section added for accepted links).
  card.querySelector(".view").addEventListener("click", () => {
    const existing = card.querySelector(".fpreview");
    if (existing) { existing.remove(); card.querySelector(".view").textContent = "View"; return; }
    const prev = document.createElement("div");
    prev.className = "fpreview md";
    prev.innerHTML = mdToHtml(item.proposed_content);
    card.appendChild(prev);
    card.querySelector(".view").textContent = "Hide";
  });
  if (!inChat) {
    card.querySelector(".fsel").addEventListener("change", (e) => {
      if (e.target.checked) state.selectedApprovals.add(item.id);
      else state.selectedApprovals.delete(item.id);
    });
  }
  const done = (text, ok) => {
    card.querySelector(".actions").remove();
    card.querySelector("textarea")?.remove();
    card.querySelector(".fpreview")?.remove();
    const s = document.createElement("div");
    s.className = "fstate" + (ok ? " ok" : "");
    s.textContent = text;
    card.appendChild(s);
  };
  card.querySelector(".approve").addEventListener("click", async () => {
    try {
      const r = await api(`/api/approvals/${item.id}/approve`, { method: "POST" });
      state.selectedApprovals.delete(item.id);
      done(`✓ approved — wrote ${r.path}`, true);
      if (!inChat) setTimeout(renderApprovals, 600);
      addMsg("assistant", `Approved — ${r.path} written to the vault${r.links.length ? `, linked to ${r.links.join(", ")}` : ""}.`);
      refresh();
    } catch (err) { done("✗ " + err.message, false); }
  });
  card.querySelector(".discard").addEventListener("click", async () => {
    try {
      await api(`/api/approvals/${item.id}/discard`, { method: "POST" });
      state.selectedApprovals.delete(item.id);
      done("✗ discarded — nothing written", false);
      addMsg("assistant", `Discarded draft ${item.proposed_path}.`);
      refresh();
    } catch (err) { done("✗ " + err.message, false); }
  });
  card.querySelector(".edit").addEventListener("click", () => {
    if (card.querySelector("textarea")) return;
    const ta = document.createElement("textarea");
    ta.value = item.proposed_content;
    card.appendChild(ta);
    const save = document.createElement("button");
    save.textContent = "Save draft";
    save.style.marginTop = "8px";
    card.appendChild(save);
    save.addEventListener("click", async () => {
      try {
        const updated = await api(`/api/approvals/${item.id}/update`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: ta.value }),
        });
        item.proposed_content = updated.proposed_content;
        ta.remove(); save.remove();
        addMsg("assistant", `Draft #${item.id} updated (still pending approval).`);
        refresh();
      } catch (err) { addMsg("assistant", err.message, true); }
    });
  });
  return card;
}

/** Consent card for editing an ai-restricted (private/hidden) note: the
 *  content would be sent to the AI provider, so the user decides per call —
 *  never remembered (groups.md traits). Replaces the old window.confirm. */
function consentCard(r) {
  const card = document.createElement("div");
  card.className = "filecard consent";
  card.innerHTML = `
    <div class="fname">${escHtml(r.path)}</div>
    <div class="fmeta">
      group: ${escHtml(r.group)} — kept away from the AI.<br>
      Send its content to the AI for this one edit? Decided per request, never remembered.
    </div>
    <div class="actions">
      <button class="keep">Keep private</button>
      <button class="send-once">Send once</button>
    </div>`;
  const done = (text, ok) => {
    card.querySelector(".actions").remove();
    const s = document.createElement("div");
    s.className = "fstate" + (ok ? " ok" : "");
    s.textContent = text;
    card.appendChild(s);
  };
  card.querySelector(".keep").addEventListener("click", () => {
    done("✗ kept private — nothing was sent or changed", false);
    addMsg("assistant", `Kept ${r.path} away from the AI — nothing was sent or changed.`);
  });
  card.querySelector(".send-once").addEventListener("click", async () => {
    card.querySelector(".send-once").disabled = true;
    try {
      const edited = await api("/api/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: r.path, instruction: r.instruction, allowPrivate: true }),
      });
      done("✓ sent for this one edit", true);
      addMsg("assistant", edited.changed
        ? `Done — edited ${edited.path} directly (with your approval for this ${r.group} note).`
        : `No changes were needed to ${edited.path}.`);
      refresh();
    } catch (err) { done("✗ " + err.message, false); }
  });
  // Safe default for keyboard users: focus lands on decline.
  setTimeout(() => card.querySelector(".keep")?.focus(), 0);
  return card;
}

/** Ingest form + batch approve/discard controls (plan Section 5, Phase 4:
 *  "batch-review imported drafts rather than one-by-one"). */
function approvalsToolbar() {
  const bar = document.createElement("div");
  bar.className = "approvals-toolbar";
  bar.innerHTML = `
    <div class="ingest-row">
      <input type="text" id="ingestPath" aria-label="File or folder to ingest" placeholder="file or folder to ingest (.txt/.md)…">
      <button id="ingestBtn">Ingest</button>
    </div>
    <div class="batch-row" id="batchRow" style="display:${state.approvals.length ? "flex" : "none"}">
      <label><input type="checkbox" id="selectAll"> select all</label>
      <button id="approveSelected">Approve selected</button>
      <button id="discardSelected">Discard selected</button>
    </div>`;

  const ingestBtn = bar.querySelector("#ingestBtn");
  ingestBtn.addEventListener("click", async () => {
    const input = bar.querySelector("#ingestPath");
    const p = input.value.trim();
    if (!p) return;
    ingestBtn.textContent = "ingesting…";
    ingestBtn.disabled = true;
    try {
      // Ingest runs as a background job on the engine; poll for progress so
      // big batches show n/total instead of a frozen button.
      await api("/api/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: p }),
      });
      let job;
      do {
        await new Promise((r) => setTimeout(r, 600));
        job = await api("/api/ingest/status");
        if (!job.finished && job.total) ingestBtn.textContent = `ingesting ${job.done}/${job.total}…`;
      } while (!job.finished);
      if (job.error) throw new Error(job.error);
      const r = job.result;
      addMsg("assistant",
        `Ingested ${r.queued.length} file(s) from ${p}` +
        (r.errors.length ? `, skipped ${r.errors.length} (unsupported extension or extraction error)` : "") +
        `. Review below — imported files are new files, so they wait for approval like anything else.`);
      input.value = "";
      await refresh();
    } catch (err) {
      addMsg("assistant", "Ingest failed: " + err.message, true);
    } finally {
      ingestBtn.textContent = "Ingest";
      ingestBtn.disabled = false;
    }
  });

  bar.querySelector("#selectAll").addEventListener("change", (e) => {
    if (e.target.checked) state.approvals.forEach((a) => state.selectedApprovals.add(a.id));
    else state.selectedApprovals.clear();
    renderApprovals();
  });
  bar.querySelector("#approveSelected").addEventListener("click", () => runBatch("approve"));
  bar.querySelector("#discardSelected").addEventListener("click", () => runBatch("discard"));
  return bar;
}

async function runBatch(action) {
  const ids = [...state.selectedApprovals];
  if (!ids.length) { addMsg("assistant", "Select at least one pending draft first (checkbox next to its filename)."); return; }
  try {
    const r = await api("/api/approvals/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, action }),
    });
    const done = action === "approve" ? r.approved.length : r.discarded.length;
    addMsg("assistant",
      `${action === "approve" ? "Approved" : "Discarded"} ${done} draft(s)` +
      (r.errors.length ? `, ${r.errors.length} failed` : "") + ".");
    state.selectedApprovals.clear();
    await refresh();
  } catch (err) {
    addMsg("assistant", "Batch action failed: " + err.message, true);
  }
}

function renderApprovals() {
  const wrap = $("approvalsScroll");
  wrap.innerHTML = "";
  wrap.appendChild(approvalsToolbar());
  if (!state.approvals.length) {
    const empty = document.createElement("div");
    empty.className = "approvals-empty";
    empty.innerHTML = "nothing pending approval<br>drafts from chat and ingested files land here";
    wrap.appendChild(empty);
    return;
  }
  for (const item of state.approvals) wrap.appendChild(fileCard(item));
}

// ------------------------------------------------------------- markdown / wikilinks

// Tiny markdown renderer: enough for vault notes. Owned by the shared
// mindlink-ui module (issue #9) so both frontends share one renderer.
function mdToHtml(raw) { return MindlinkUI.mdToHtml(raw); }

/** Resolve a wikilink target to an indexed note path (Obsidian-style:
 *  exact path first, then basename). */
function resolveWikilinkUI(target) {
  return MindlinkUI.resolveWikilink(target, state.graph?.notes ?? []);
}

// ------------------------------------------------------------- note reader

/**
 * Editable tag chips for the note reader: × removes a tag, "+ tag" opens an
 * input suggesting existing vault tags (or creating a brand-new one). Every
 * change replaces the note's full tag list via POST /api/tags.
 */
function noteTagsEditor(relPath, tags, group) {
  const meta = document.createElement("div");
  meta.className = "meta";

  if (group) {
    // Classic shows a plain group chip; the 3D view injects its own editor
    // (noteGroupEditor) via the hook so this shared code stays view-agnostic.
    if (viewHooks.groupChip) {
      meta.appendChild(viewHooks.groupChip(relPath, group));
    } else {
      const g = document.createElement("span");
      g.className = `chip group g-${group}`;
      g.textContent = group;
      g.title = "link group — set per note via `group:` frontmatter, per folder via groups.md";
      meta.appendChild(g);
    }
  }

  const save = async (next) => {
    try {
      await api("/api/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: relPath, tags: next }),
      });
      await refresh();
      openNote(relPath);
    } catch (err) {
      addMsg("assistant", "Tag update failed: " + err.message, true);
    }
  };

  for (const t of tags) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = "#" + t;
    const x = document.createElement("span");
    x.className = "x";
    x.textContent = "×";
    x.title = `remove #${t}`;
    x.setAttribute("aria-label", `remove #${t}`);
    act(x, () => save(tags.filter((v) => v !== t)));
    chip.appendChild(x);
    meta.appendChild(chip);
  }

  const add = document.createElement("span");
  add.className = "chip add";
  add.textContent = "+ tag";
  const editor = document.createElement("span");
  editor.className = "tag-editor";
  editor.style.display = "none";
  const input = document.createElement("input");
  input.placeholder = "tag…";
  input.setAttribute("aria-label", "new tag");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-controls", "tagSuggest");
  input.setAttribute("aria-autocomplete", "list");
  input.spellcheck = false;
  const suggest = document.createElement("div");
  suggest.className = "tag-suggest";
  suggest.id = "tagSuggest";
  suggest.setAttribute("role", "listbox");
  editor.appendChild(input);
  editor.appendChild(suggest);
  meta.appendChild(add);
  meta.appendChild(editor);

  const allTags = [...new Set((state.graph?.notes ?? []).flatMap((n) => n.tags))].sort();
  const clean = (v) => v.trim().replace(/^#/, "").toLowerCase();

  const close = () => {
    editor.style.display = "none";
    add.style.display = "";
    suggest.innerHTML = "";
    input.value = "";
  };
  const commit = (v) => {
    const t = clean(v);
    if (!t || tags.includes(t)) return close();
    save([...tags, t]);
  };
  let selIdx = -1;
  const optionEls = () => [...suggest.querySelectorAll(".opt")];
  const setSel = (i) => {
    const opts = optionEls();
    selIdx = i;
    opts.forEach((o, j) => {
      o.classList.toggle("sel", j === i);
      o.setAttribute("aria-selected", String(j === i));
    });
    if (i >= 0) {
      input.setAttribute("aria-activedescendant", opts[i].id);
      opts[i].scrollIntoView({ block: "nearest" });
    } else input.removeAttribute("aria-activedescendant");
  };
  const renderSuggest = () => {
    const q = clean(input.value);
    suggest.innerHTML = "";
    selIdx = -1;
    input.removeAttribute("aria-activedescendant");
    const opts = allTags.filter((t) => !tags.includes(t) && (!q || t.includes(q)));
    const addRow = (label, value, extraClass = "") => {
      const row = document.createElement("div");
      row.className = "opt" + extraClass;
      row.id = "tagopt-" + optionEls().length;
      row.setAttribute("role", "option");
      row.dataset.value = value;
      row.textContent = label;
      // mousedown (not click) so it fires before the input's blur closes us
      row.addEventListener("mousedown", (e) => { e.preventDefault(); commit(value); });
      suggest.appendChild(row);
    };
    for (const t of opts.slice(0, 8)) addRow("#" + t, t);
    if (q && !opts.includes(q)) addRow(`create #${q}`, q, " new");
  };

  act(add, () => {
    add.style.display = "none";
    editor.style.display = "";
    renderSuggest();
    input.focus();
  });
  input.addEventListener("input", renderSuggest);
  input.addEventListener("keydown", (e) => {
    const n = optionEls().length;
    if (e.key === "ArrowDown" && n) { e.preventDefault(); setSel((selIdx + 1) % n); }
    else if (e.key === "ArrowUp" && n) { e.preventDefault(); setSel((selIdx - 1 + n) % n); }
    else if (e.key === "Enter") commit(selIdx >= 0 ? optionEls()[selIdx].dataset.value : input.value);
    else if (e.key === "Escape") { e.stopPropagation(); close(); add.focus(); }
  });
  input.addEventListener("blur", () => setTimeout(close, 120));

  return meta;
}

/** Shared reader core: mark the note selected, fetch its content, resolve the
 *  note object, then delegate the view-specific DOM rendering to the hook
 *  registered by the page (side panel for classic, note card for index). */
async function openNote(relPath) {
  state.selected = relPath;
  $("topPath").innerHTML = `~/vault/<span>${escHtml(relPath)}</span>`;
  try {
    const { content } = await api(`/api/note?path=${encodeURIComponent(relPath)}`);
    // rawGraph, not the filtered view: a hidden note opened via a direct
    // wikilink still shows its tags and group chip.
    const note = (state.rawGraph?.notes ?? []).find((n) => n.path === relPath);
    viewHooks.renderNote?.({ relPath, content, note, error: null });
  } catch (err) {
    viewHooks.renderNote?.({ relPath, content: null, note: null, error: err });
  }
}

// Wikilinks inside the reader navigate between notes (click or Enter).
function followWikilink(wl) {
  const target = resolveWikilinkUI(wl.dataset.target);
  if (target) openNote(target);
  else { wl.classList.add("dead"); wl.removeAttribute("tabindex"); }
}

// ------------------------------------------------------------- unlinked mentions

/** Build the unlinked mentions block for the current note. */
function unlinkedBlock(relPath) {
  const wrap = document.createElement("div");
  wrap.className = "unlinked";
  const label = document.createElement("div");
  label.className = "ul-label";
  label.textContent = "Unlinked mentions";
  wrap.appendChild(label);

  const matches = (state.unlinked ?? []).filter((m) => m.source === relPath);
  if (!matches.length) {
    const none = document.createElement("span");
    none.className = "ul-none";
    none.textContent = "No unlinked mentions found — link a [[wikilink]] to see it here";
    wrap.appendChild(none);
    return wrap;
  }

  for (const m of matches) {
    const row = document.createElement("span");
    row.className = "ul-row";
    const targetText = m.target.replace(/\.md$/, "");
    const name = document.createElement("span");
    name.textContent = targetText;
    name.title = m.target;
    const btn = document.createElement("button");
    btn.className = "ul-btn";
    btn.textContent = "Link";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Linking…";
      try {
        await api("/api/link", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: relPath, target: m.target }),
        });
        await refresh();
        openNote(relPath);
      } catch (err) {
        addMsg("assistant", "Link failed: " + err.message, true);
        btn.disabled = false;
        btn.textContent = "Link";
      }
    });
    act(name, () => openNote(m.target));
    row.appendChild(name);
    row.appendChild(btn);
    wrap.appendChild(row);
  }
  return wrap;
}

/** Load unlinked mentions vault-wide and render them under the opened note. */
async function loadUnlinked(relPath) {
  try {
    const { items } = await api("/api/unlinked");
    state.unlinked = Array.isArray(items) ? items : [];
  } catch {
    state.unlinked = [];
  }
  const container = $("readerBody") || $("panelBody");
  if (!container) return;
  const existing = container.querySelector(".unlinked");
  if (existing) existing.remove();
  container.appendChild(unlinkedBlock(relPath));
}

// ------------------------------------------------------------- chat

function addMsg(who, text, isErr = false) {
  const el = document.createElement("div");
  el.className = "msg " + (who === "user" ? "user" : "assistant");
  const body = document.createElement("div");
  body.className = "body" + (isErr ? " err" : "");
  body.textContent = text;
  el.innerHTML = `<div class="who">${who === "user" ? "You" : "LFE Mindlink"}</div>`;
  el.appendChild(body);
  $("chatScroll").appendChild(el);
  $("chatScroll").scrollTop = $("chatScroll").scrollHeight;
  return el;
}

async function sendChat() {
  const input = $("chatInput");
  const message = input.value.trim();
  if (!message) return;
  input.value = "";
  addMsg("user", message);
  const thinking = addMsg("assistant", "…");
  $("syncText").textContent = "working…";
  try {
    const r = await api("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    });
    thinking.remove();
    if (r.type === "notebook") {
      const msg = addMsg("assistant", `Created notebook draft: ${r.notebook.topic ?? "Untitled notebook"}. Approve to create files.`);
      const list = document.createElement("div");
      list.className = "notebook-list";
      for (const item of r.notebook.notes ?? []) {
        const card = fileCard({
          id: item.id,
          proposed_path: item.path,
          proposed_tags: item.tags ?? [],
          proposed_links: (item.links ?? []).map((l) => l.path),
          proposed_content: item.content,
        }, { inChat: true });
        card.classList.add("notebook-item");
        list.appendChild(card);
      }
      msg.appendChild(list);
    } else if (r.type === "queued") {
      const msg = addMsg("assistant",
        `Drafted a new note and proposed ${r.item.links.length} link${r.item.links.length === 1 ? "" : "s"}. This creates a file, so it's queued for your review.`);
      msg.appendChild(fileCard({
        id: r.item.id,
        proposed_path: r.item.path,
        proposed_tags: r.item.tags,
        proposed_links: r.item.links.map((l) => l.path),
        proposed_content: r.item.content,
      }, { inChat: true }));
    } else if (r.type === "edited") {
      addMsg("assistant", r.changed
        ? `Done — edited ${r.path} directly. Applied automatically, no new file created.`
        : `No changes were needed for ${r.path}.`);
      viewHooks.onEdited?.(r);
    } else if (r.type === "consent") {
      const msg = addMsg("assistant",
        `${r.path} is in the ${r.group} group, which is kept away from the AI.`);
      msg.appendChild(consentCard(r));
    } else {
      addMsg("assistant", r.reply);
    }
    await refresh();
  } catch (err) {
    thinking.remove();
    addMsg("assistant", "Error: " + err.message, true);
    refresh();
  }
}

// ------------------------------------------------------------- bootstrap

/** Wire the shared DOM events + run the first refresh + start the poll.
 *  `hooks` lets each view inject its renderer-specific behaviour:
 *    render()     — re-render everything after a data refresh / toggle
 *    renderNote() — open + populate the note reader for a note
 *    onEdited(r)  — called in the chat "edited" branch (index re-opens the note)
 *    groupChip()  — optional: render the group chip/editor in the tag editor */
function initApp(hooks = {}) {
  viewHooks = {
    render: hooks.render ?? (() => {}),
    renderNote: hooks.renderNote ?? (() => {}),
    onEdited: hooks.onEdited ?? (() => {}),
    groupChip: hooks.groupChip ?? null,
  };
  const ht = $("hiddenToggle");
  if (ht) ht.addEventListener("click", toggleHidden);
  const cs = $("chatSend");
  if (cs) cs.addEventListener("click", sendChat);
  const ci = $("chatInput");
  if (ci) ci.addEventListener("keydown", (e) => { if (e.key === "Enter") sendChat(); });

  refresh();
  // Issue #18 / #27: push instead of poll. Subscribe to the engine's
  // SSE stream so the UI re-refreshes the instant a note changes —
  // an idle vault triggers zero reconcile work. If SSE can't connect
  // (older engine / non-browser), fall back to the 15s poll.
  let usingPush = false;
  try {
    const es = new EventSource("/api/events");
    es.addEventListener("note-changed", () => refresh());
    es.addEventListener("approvals", () => refresh());
    es.onerror = () => { if (!usingPush) { usingPush = false; startPoll(); } };
    es.onopen = () => { usingPush = true; };
  } catch {
    startPoll();
  }
  function startPoll() {
    setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  }
  // Catch up immediately when the tab/window returns to focus.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
}

export {
  servedByEngine, API, $, escHtml, act, state, api,
  showHidden, hiddenGroupSet, canLinkGroups, groupOfNote,
  isUnderHiddenFolder, allHiddenFolders, localHiddenFolders, setLocalHiddenFolders,
  applyHiddenFilter, toggleHidden, refresh,
  fileCard, consentCard, approvalsToolbar, renderApprovals, runBatch,
  mdToHtml, resolveWikilinkUI, followWikilink, noteTagsEditor, openNote,
  addMsg, sendChat, initApp,
};
