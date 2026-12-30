// vaultView.js — Settings > "vault", "hidden folders" and "system / hidden
// folders": builds the DOM and wires events. The rules live in vaultModel.js.
//
// deps (all injected by index.html):
//   api, state, addMsg, escHtml, $, refresh, rerender (re-renders all of settings),
//   reloadHidden (redraws just the hidden-folders card + engine counts),
//   renderExplorer, renderGraph, hideFolder, applyHiddenFilter,
//   localHiddenFolders, setLocalHiddenFolders, clearPersistedPositions,
//   storage (localStorage-like: getItem/setItem)

import * as V from "./vaultModel.js";

const post = (api, path, body) =>
  api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** vault roots: two saved choices, one active. `home` is the engine's home dir. */
export function createRootsSection(deps, settings, home) {
  const { api, state, addMsg, escHtml, $, refresh, rerender, clearPersistedPositions, storage } = deps;
  const resolved = V.resolveRoots({
    storedDevice: storage.getItem("vm-root-device"),
    storedVault: storage.getItem("vm-root-vault"),
    home,
    activeVault: settings.vault,
  });
  const roots = resolved.roots;
  if (resolved.persistVault) storage.setItem("vm-root-vault", roots.vault);

  const rootsGroup = document.createElement("div");
  rootsGroup.className = "settings-group";
  const labels = V.rootButtonLabels(V.isDeviceRoot(settings.vault, roots));
  rootsGroup.innerHTML = `
    <div class="sg-label">vault</div>
    <div class="button-row">
      <button class="primary" id="useDevice">${labels.device}</button>
      <button class="primary" id="useVault">${labels.vault}</button>
    </div>
    <div class="sg-note">device root = one combined graph; personal vault = a subfolder inside it. Switching lasts until the engine restarts.</div>
    <div class="root-edit">
      <button id="editRoots" class="secondary">Change paths</button>
      <div id="rootEditForm" class="hidden">
        <div class="field">
          <label for="root_device">device root</label>
          <input type="text" id="root_device" value="${escHtml(roots.device)}">
        </div>
        <div class="field">
          <label for="root_vault">personal vault</label>
          <input type="text" id="root_vault" value="${escHtml(roots.vault)}">
        </div>
        <button id="saveRoots" class="secondary">Save paths</button>
      </div>
    </div>`;

  const setRoot = async (p) => {
    const deviceBtn = rootsGroup.querySelector("#useDevice");
    const vaultBtn = rootsGroup.querySelector("#useVault");
    deviceBtn.textContent = "Use device root";
    vaultBtn.textContent = "Use personal vault";
    deviceBtn.disabled = true;
    vaultBtn.disabled = true;
    const loadingBtn = document.createElement("button");
    loadingBtn.className = "primary";
    loadingBtn.textContent = "switching…";
    rootsGroup.querySelector(".button-row").insertBefore(loadingBtn, deviceBtn);
    try {
      const r = await post(api, "/api/vault", { path: p });
      clearPersistedPositions();
      state.selected = null;
      state.expOpen = null;
      $("topPath").innerHTML = `~/vault/`;
      addMsg("assistant", `Switched root: ${r.vault}`);
      await refresh();
      rerender();
    } catch (err) {
      addMsg("assistant", "Couldn't switch root: " + err.message, true);
    } finally {
      loadingBtn.remove();
      deviceBtn.disabled = false;
      vaultBtn.disabled = false;
    }
  };

  const showActive = (onDevice) => {
    const l = V.rootButtonLabels(onDevice);
    rootsGroup.querySelector("#useDevice").textContent = l.device;
    rootsGroup.querySelector("#useVault").textContent = l.vault;
  };
  rootsGroup.querySelector("#useDevice").addEventListener("click", async () => {
    await setRoot(roots.device);
    showActive(true);
  });
  rootsGroup.querySelector("#useVault").addEventListener("click", async () => {
    await setRoot(roots.vault);
    showActive(false);
  });

  const editForm = rootsGroup.querySelector("#rootEditForm");
  rootsGroup.querySelector("#editRoots").addEventListener("click", () => {
    const visible = editForm.classList.toggle("hidden") === false;
    rootsGroup.querySelector("#editRoots").textContent = visible ? "Hide paths" : "Change paths";
  });
  rootsGroup.querySelector("#saveRoots").addEventListener("click", () => {
    const clean = V.cleanRootPaths(
      rootsGroup.querySelector("#root_device").value,
      rootsGroup.querySelector("#root_vault").value,
    );
    if (!clean) return;
    storage.setItem("vm-root-device", clean.device);
    storage.setItem("vm-root-vault", clean.vault);
    roots.device = clean.device;
    roots.vault = clean.vault;
    addMsg("assistant", `Saved paths: device=${clean.device}; vault=${clean.vault}`);
  });

  // status-bar root chip mirrors the active root
  $("rootChip").textContent = V.rootChipText(settings.vault, roots);
  return rootsGroup;
}

/**
 * hidden folders: vault-level (shared, .mindlink/settings.json) union
 * local-only (this browser/device, localStorage) — see hideFolder() and the
 * explorer's right-click menu. Suppression is full (explorer, search, graph,
 * AI context) and gated by the same #hiddenToggle reveal as hidden-trait groups.
 */
export function createHiddenFoldersSection(deps, settings) {
  const {
    api, state, addMsg, escHtml, reloadHidden, renderExplorer, renderGraph, hideFolder,
    applyHiddenFilter, localHiddenFolders, setLocalHiddenFolders,
  } = deps;
  const hiddenGroup = document.createElement("div");
  hiddenGroup.className = "settings-group";
  const vaultHidden = settings.hiddenFolders ?? [];
  const localHidden = localHiddenFolders();
  const folderRow = (key) => `
    <div class="grp-row">
      <span class="grp-name">${escHtml(key || "(root)")}/</span>
      <button type="button" class="rm" data-key="${escHtml(key)}" aria-label="un-hide ${escHtml(key || "root")}">×</button>
    </div>`;
  hiddenGroup.innerHTML = `
    <div class="sg-label">hidden folders</div>
    <div class="sg-sub">this vault (shared via .mindlink/settings.json)</div>
    <div id="hfVault">${vaultHidden.length ? vaultHidden.map((k) => folderRow(k)).join("") : `<div class="sg-note">none — right-click a folder in the explorer to hide it</div>`}</div>
    <div class="sg-sub">this device only (local, doesn't travel with the vault)</div>
    <div id="hfLocal">${localHidden.length ? localHidden.map((k) => folderRow(k)).join("") : `<div class="sg-note">none</div>`}</div>
    <div class="grp-row" style="margin-top:8px;">
      <select id="hfAddSelect" class="fit" aria-label="folder to hide"></select>
      <button type="button" id="hfAddVault">Hide (vault)</button>
      <button type="button" id="hfAddLocal" class="subtle">Hide (this device)</button>
    </div>
    <div class="sg-note">hiding is recursive — a hidden folder's whole subtree goes with it. All hidden folders reveal together via the "hidden" button in the topbar (session-only).</div>`;

  const hfSelect = hiddenGroup.querySelector("#hfAddSelect");
  const candidates = V.hideCandidates(state.rawGraph?.folders, vaultHidden, localHidden);
  hfSelect.innerHTML = candidates.length
    ? candidates.map((f) => `<option value="${escHtml(f)}">${escHtml(f)}/</option>`).join("")
    : `<option value="">no foldable folders</option>`;
  hfSelect.disabled = !candidates.length;

  // after any change to what's hidden: re-filter, redraw the views, redraw just this card
  const redraw = () => { applyHiddenFilter(); renderExplorer(); renderGraph(); reloadHidden(); };

  hiddenGroup.querySelector("#hfAddVault").addEventListener("click", () => hfSelect.value && hideFolder(hfSelect.value));
  hiddenGroup.querySelector("#hfAddLocal").addEventListener("click", () => {
    if (!hfSelect.value) return;
    setLocalHiddenFolders(V.withFolder(localHiddenFolders(), hfSelect.value));
    redraw();
  });
  hiddenGroup.querySelectorAll("#hfVault .rm").forEach((btn) =>
    btn.addEventListener("click", async () => {
      try {
        const r = await post(api, "/api/folders/hidden", { hiddenFolders: V.withoutFolder(vaultHidden, btn.dataset.key) });
        if (state.rawGraph) state.rawGraph.hiddenFolders = r.hiddenFolders;
        redraw();
      } catch (err) {
        addMsg("assistant", "Couldn't un-hide folder: " + err.message, true);
      }
    })
  );
  hiddenGroup.querySelectorAll("#hfLocal .rm").forEach((btn) =>
    btn.addEventListener("click", () => {
      setLocalHiddenFolders(V.withoutFolder(localHiddenFolders(), btn.dataset.key));
      redraw();
    })
  );
  return hiddenGroup;
}

/**
 * reveal system folders: dot-folders (and, on Windows, real attribute-hidden
 * folders) are invisible to the vault walk by default — this is an explicit,
 * opt-in scan (engine listHiddenCandidates / scanHiddenCandidates) that lets
 * you selectively bring one into the index from then on.
 */
export function createRevealSection(deps, settings) {
  const { api, addMsg, escHtml, refresh, renderExplorer } = deps;
  const revealGroup = document.createElement("div");
  revealGroup.className = "settings-group";
  const revealedNow = new Set(settings.revealedFolders ?? []);
  revealGroup.innerHTML = `
    <div class="sg-label">system / hidden folders</div>
    <div class="sg-note">dot-folders (and real Windows-hidden folders) are never indexed or shown unless you reveal them here. Revealing indexes their notes like any other folder — click again to hide them.</div>
    <button type="button" id="scanHidden" style="margin-top:8px;">Scan for hidden folders</button>
    <div id="hiddenCandidates" style="margin-top:8px; display:flex; flex-wrap:wrap; gap:5px;"></div>`;
  revealGroup.querySelector("#scanHidden").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const out = revealGroup.querySelector("#hiddenCandidates");
    btn.textContent = "scanning…";
    btn.disabled = true;
    try {
      const { candidates } = await api("/api/folders/hidden-candidates");
      out.innerHTML = "";
      if (!candidates.length) {
        out.innerHTML = `<div class="sg-note">no hidden folders found</div>`;
      }
      for (const c of candidates) {
        const chip = document.createElement("span");
        const look = V.revealChip(revealedNow, c);
        chip.className = "tgt-chip" + (look.on ? " on" : "");
        chip.textContent = c;
        chip.title = look.title;
        chip.addEventListener("click", async () => {
          try {
            const r = await post(api, "/api/folders/revealed", { revealedFolders: V.toggleRevealed(revealedNow, c) });
            revealedNow.clear();
            for (const f of r.revealedFolders) revealedNow.add(f);
            const now = V.revealChip(revealedNow, c);
            chip.classList.toggle("on", now.on);
            chip.title = now.title;
            await refresh();
            renderExplorer();
          } catch (err) {
            addMsg("assistant", "Couldn't update revealed folders: " + err.message, true);
          }
        });
        out.appendChild(chip);
      }
    } catch (err) {
      out.innerHTML = `<div class="sg-note">scan failed: ${escHtml(err.message)}</div>`;
    } finally {
      btn.textContent = "Scan for hidden folders";
      btn.disabled = false;
    }
  });
  return revealGroup;
}
