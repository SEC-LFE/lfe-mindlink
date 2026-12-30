// engineView.js — Settings > "ai provider", "filesystem watcher", "engine"
// and "maintenance": builds the DOM and wires events. Rules and wording live
// in engineModel.js.
//
// deps (injected by index.html): api, addMsg, escHtml, refresh,
//   openResetModal, confirm, address (the engine's base URL)

import * as E from "./engineModel.js";

const postJson = (api, path, body) =>
  api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** AI provider (persisted per-vault in .mindlink/settings.json). */
export function createProviderSection(deps, settings) {
  const { api, addMsg, escHtml, refresh } = deps;
  const provGroup = document.createElement("div");
  provGroup.className = "settings-group";
  provGroup.innerHTML = `
    <div class="sg-label">ai provider</div>
    <select id="setProvider" aria-label="AI provider">
      ${E.PROVIDERS.map((p) =>
        `<option value="${p}" ${settings.provider === p ? "selected" : ""}>${p}</option>`).join("")}
    </select>
    <div id="provFields"></div>
    <button id="saveProvider">Save provider settings</button>
    <div class="sg-note" id="provNote"></div>`;
  const provFields = provGroup.querySelector("#provFields");
  const provNote = provGroup.querySelector("#provNote");
  const renderProvFields = () => {
    const p = provGroup.querySelector("#setProvider").value;
    const form = E.providerForm(p);
    if (p === "ollama") {
      provFields.innerHTML = `
        <input type="text" id="setOllamaHost" placeholder="ollama host" aria-label="Ollama host" value="${escHtml(settings.ollamaHost)}">
        <input type="text" id="setOllamaModel" placeholder="ollama model" aria-label="Ollama model" value="${escHtml(settings.ollamaModel)}">`;
    } else if (p === "claude") {
      provFields.innerHTML = `<input type="text" id="setClaudeModel" placeholder="claude model" aria-label="Claude model" value="${escHtml(settings.claudeModel)}">`;
    } else {
      provFields.innerHTML = "";
    }
    provNote.textContent = form.note;
  };
  provGroup.querySelector("#setProvider").addEventListener("change", renderProvFields);
  renderProvFields();
  provGroup.querySelector("#saveProvider").addEventListener("click", async () => {
    const btn = provGroup.querySelector("#saveProvider");
    const value = (id) => provGroup.querySelector(id)?.value;
    const patch = E.providerPatch(provGroup.querySelector("#setProvider").value, {
      ollamaHost: value("#setOllamaHost"),
      ollamaModel: value("#setOllamaModel"),
      claudeModel: value("#setClaudeModel"),
    });
    btn.textContent = "saving…";
    try {
      settings = { ...settings, ...(await postJson(api, "/api/settings", patch)) };
      btn.textContent = "saved ✓";
      addMsg("assistant", E.providerSavedMessage(settings.provider));
      setTimeout(() => { btn.textContent = "Save provider settings"; }, 1500);
      refresh();
    } catch (err) {
      btn.textContent = "Save provider settings";
      addMsg("assistant", "Couldn't save settings: " + err.message, true);
    }
  });
  return provGroup;
}

/** Filesystem watcher (issue #36): auto-sync on external changes. */
export function createWatcherSection(deps, settings) {
  const { api, addMsg } = deps;
  const watcherGroup = document.createElement("div");
  watcherGroup.className = "settings-group";
  watcherGroup.innerHTML = `
    <div class="sg-label">filesystem watcher</div>
    <label class="toggle-row"><input type="checkbox" id="setWatcher" ${settings.watcher ? "checked" : ""}>
      <span>auto-sync on external file changes (requires <code>mindlink serve</code>)</span></label>
    <div class="sg-note">Watches the vault with chokidar. When enabled, edits in external tools (Obsidian, vim) sync to the graph within ~500ms.</div>`;
  watcherGroup.querySelector("#setWatcher").addEventListener("change", async (e) => {
    const enabled = e.target.checked;
    try {
      const result = await postJson(api, "/api/settings", { watcher: enabled });
      settings = { ...settings, watcher: result.watcher };
      addMsg("assistant", E.watcherMessage(enabled));
    } catch (err) {
      e.target.checked = !enabled;
      addMsg("assistant", "Couldn't toggle watcher: " + err.message, true);
    }
  });
  return watcherGroup;
}

/** engine info card with the sync / folder-index / embeddings buttons. */
export function createEngineSection(deps, counts) {
  const { api, addMsg, escHtml, refresh, address } = deps;
  const infoGroup = document.createElement("div");
  infoGroup.className = "settings-group";
  infoGroup.innerHTML = `
    <div class="sg-label">engine</div>
    <div class="kv"><b>address</b>${escHtml(address)}</div>
    <div class="kv"><b>index</b>${E.indexLine(counts)}</div>
    <div class="kv"><b>classic interface</b><a href="classic.html" style="color:var(--accent);">classic.html</a> — the previous graph-first UI, kept as a fallback</div>`;
  const btnRow = document.createElement("div");
  btnRow.style.cssText = "display:flex; gap:8px; flex-wrap:wrap; margin-top:8px;";
  const mkBtn = (label, fn) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.addEventListener("click", () => fn(b));
    btnRow.appendChild(b);
    return b;
  };
  mkBtn("Sync now", async (b) => {
    b.textContent = "syncing…";
    try {
      const r = await api("/api/sync", { method: "POST" });
      b.textContent = E.syncLabel(r);
      await refresh();
    } catch (err) { b.textContent = "sync failed: " + err.message; }
  });
  mkBtn("Generate folder indexes", async (b) => {
    b.textContent = "indexing…";
    b.disabled = true;
    try {
      const r = await api("/api/index-folders", { method: "POST" });
      addMsg("assistant", E.folderIndexMessage(r));
      await refresh();
    } catch (err) {
      addMsg("assistant", "Folder indexing failed: " + err.message, true);
    } finally {
      b.textContent = "Generate folder indexes";
      b.disabled = false;
    }
  });
  mkBtn("Recompute embeddings", async (b) => {
    b.textContent = "embedding…";
    b.disabled = true;
    try {
      const r = await api("/api/embed", { method: "POST" });
      addMsg("assistant", E.embedMessage(r));
    } catch (err) {
      addMsg("assistant", "Embedding failed: " + err.message, true);
    } finally {
      b.textContent = "Recompute embeddings";
      b.disabled = false;
    }
  });
  infoGroup.appendChild(btnRow);
  return infoGroup;
}

/** maintenance: reset / delete generated files + your notes. */
export function createMaintenanceSection(deps) {
  const { api, addMsg, refresh, openResetModal, confirm } = deps;
  const maintGroup = document.createElement("div");
  maintGroup.className = "settings-group";
  maintGroup.innerHTML = `
    <div class="sg-label">maintenance</div>
    <div class="sg-note">Remove files the engine generated (indexes, linkmap, cache) or delete your own notes. Opens a picker — nothing is deleted without confirmation.</div>
    <button id="openResetBtn" class="danger">reset / delete files…</button>
    <div class="sg-note sg-note-danger">Erase the ENTIRE vault: every note and generated file, leaving the app configured and empty. Cannot be undone.</div>
    <button id="wipeAllBtn" class="danger">reset entire vault…</button>`;
  maintGroup.querySelector("#openResetBtn").addEventListener("click", openResetModal);
  maintGroup.querySelector("#wipeAllBtn").addEventListener("click", async () => {
    if (!confirm(E.WIPE_CONFIRM)) return;
    try {
      const r = await api("/api/wipe-all", { method: "POST" });
      addMsg("assistant", E.wipeMessage(r));
      await refresh();
    } catch (e) { addMsg("assistant", "Reset failed: " + e.message, true); }
  });
  return maintGroup;
}
