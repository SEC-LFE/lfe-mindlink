// groupsView.js — Settings > "link groups": builds the DOM and wires events.
// Every rule (cascade on remove, hidden implies private, name validation …)
// lives in groupsModel.js; this file only renders a config and reports clicks.
//
// createGroupsSection(deps, groupsCfg) -> <div class="settings-group">
//   groupsCfg : the GET /api/groups payload
//   deps      : { api, state, addMsg, act, escHtml, openNote, afterSave }
//               afterSave() runs after a successful save (the app refreshes
//               the graph and re-renders settings).

import * as G from "./groupsModel.js";

export function createGroupsSection(deps, groupsCfg) {
  const { api, state, addMsg, act, escHtml, openNote, afterSave } = deps;
  let cfg = G.cloneConfig(groupsCfg);

  const section = document.createElement("div");
  section.className = "settings-group";
  section.innerHTML = `
      <div class="sg-label">link groups</div>
      <div id="grpForm"></div>
      <div style="margin-top:10px; display:flex; gap:8px; align-items:center;">
        <button id="saveGroupsForm">Save groups</button>
        <button id="toggleGroupsRaw" class="subtle">edit raw groups.md</button>
      </div>
      <div class="sg-note">${groupsCfg.exists
        ? "saved to <vault>/groups.md — folder defaults & who-may-link-to-whom rules travel with the notes"
        : "groups.md doesn't exist yet — saving creates it"}</div>
      <div id="groupsRawWrap" style="display:none; margin-top:8px;">
        <textarea class="groups-raw" id="groupsRaw" spellcheck="false" aria-label="groups.md contents"></textarea>
        <button id="saveGroups">Save raw groups.md</button>
      </div>`;
  section.querySelector("#groupsRaw").value = groupsCfg.raw;

  const form = section.querySelector("#grpForm");

  // Apply a model transition and redraw the form.
  const update = (next) => { cfg = next; renderForm(); };

  const sub = (text) => {
    const d = document.createElement("div");
    d.className = "sg-sub";
    d.textContent = text;
    form.appendChild(d);
  };
  const rmBtn = (title, fn) => {
    const b = document.createElement("button");
    b.className = "rm";
    b.textContent = "×";
    b.title = title;
    b.setAttribute("aria-label", title);
    b.addEventListener("click", fn);
    return b;
  };
  const groupSelect = (names, value, label, onchange) => {
    const s = document.createElement("select");
    s.className = "fit";
    s.setAttribute("aria-label", label);
    for (const n of names) s.append(new Option(n, n, false, n === value));
    s.addEventListener("change", () => onchange(s.value));
    return s;
  };
  const check = (label, checked, disabled, onchange) => {
    const l = document.createElement("label");
    const c = document.createElement("input");
    c.type = "checkbox";
    c.checked = checked;
    c.disabled = disabled;
    c.addEventListener("change", () => onchange(c.checked));
    l.appendChild(c);
    l.appendChild(document.createTextNode(label));
    return l;
  };
  const arrowEl = () => {
    const a = document.createElement("span");
    a.className = "arrow";
    a.textContent = "→";
    return a;
  };

  function renderGroupsAndTraits(names) {
    sub("groups · private = kept from the AI, hidden = behind the reveal toggle");
    for (const name of names) {
      const row = document.createElement("div");
      row.className = "grp-row";
      const traits = new Set(cfg.groups[name]);
      const cls = G.groupClass(traits);
      const nm = document.createElement("span");
      nm.className = "grp-name" + (cls ? " " + cls : "");
      nm.textContent = name;
      row.appendChild(nm);
      if (G.BUILTIN.includes(name)) {
        const b = document.createElement("span");
        b.className = "builtin";
        b.textContent = G.BUILTIN_NOTE[name];
        row.appendChild(b);
      } else {
        row.appendChild(check("private", traits.has(G.PRIVATE), traits.has(G.HIDDEN),
          (on) => update(G.setPrivate(cfg, name, on))));
        row.appendChild(check("hidden", traits.has(G.HIDDEN), false,
          (on) => update(G.setHidden(cfg, name, on))));
        row.appendChild(rmBtn(`remove group ${name}`, () => update(G.removeGroup(cfg, name))));
      }
      form.appendChild(row);
    }
    const addRow = document.createElement("div");
    addRow.className = "grp-row";
    const addInput = document.createElement("input");
    addInput.type = "text";
    addInput.placeholder = "new group name…";
    addInput.setAttribute("aria-label", "new group name");
    addInput.spellcheck = false;
    const addBtn = document.createElement("button");
    addBtn.className = "subtle";
    addBtn.textContent = "+ add group";
    const addGroup = () => {
      const r = G.checkNewGroupName(cfg, addInput.value);
      if (!r.ok) {
        if (r.reason === "invalid") addMsg("assistant", G.invalidNameMessage(r.name), true);
        return;
      }
      update(G.addGroup(cfg, r.name));
    };
    addBtn.addEventListener("click", addGroup);
    addInput.addEventListener("keydown", (e) => { if (e.key === "Enter") addGroup(); });
    addRow.appendChild(addInput);
    addRow.appendChild(addBtn);
    form.appendChild(addRow);
  }

  function renderFolderDefaults(names) {
    sub("folder defaults · notes in these folders (without their own group) get the group");
    const dl = document.createElement("datalist");
    dl.id = "vmFolderList";
    for (const f of G.folderCandidates(state.rawGraph?.notes)) dl.append(new Option(f));
    form.appendChild(dl);
    cfg.folderDefaults.forEach((d, i) => {
      const row = document.createElement("div");
      row.className = "grp-row";
      const folder = document.createElement("input");
      folder.type = "text";
      folder.placeholder = "folder (e.g. Journal or Work/Clients)";
      folder.setAttribute("aria-label", "folder path");
      folder.setAttribute("list", "vmFolderList");
      folder.spellcheck = false;
      folder.value = d.folder;
      // typing edits the config but does not redraw (it would drop focus)
      folder.addEventListener("input", () => { cfg = G.setFolderDefault(cfg, i, { folder: folder.value }); });
      row.appendChild(folder);
      row.appendChild(arrowEl());
      row.appendChild(groupSelect(names, d.group, "default group for this folder",
        (v) => { cfg = G.setFolderDefault(cfg, i, { group: v }); }));
      row.appendChild(rmBtn("remove folder default", () => update(G.removeFolderDefault(cfg, i))));
      form.appendChild(row);
    });
    const addFolder = document.createElement("button");
    addFolder.className = "subtle";
    addFolder.textContent = "+ folder default";
    addFolder.addEventListener("click", () => {
      update(G.addFolderDefault(cfg));
      const inputs = form.querySelectorAll('input[aria-label="folder path"]');
      inputs[inputs.length - 1]?.focus();
    });
    form.appendChild(addFolder);
  }

  function renderLinkRules(names) {
    sub("link rules · which groups a group's notes may link to (a group always links within itself; no rule = itself + public)");
    for (const src of Object.keys(cfg.rules)) {
      const row = document.createElement("div");
      row.className = "grp-row";
      const nm = document.createElement("span");
      nm.className = "grp-name";
      nm.textContent = src;
      row.appendChild(nm);
      row.appendChild(arrowEl());
      for (const target of [...names, "*"]) {
        const chip = document.createElement("span");
        chip.className = "tgt-chip" + (cfg.rules[src].includes(target) ? " on" : "");
        chip.textContent = target === "*" ? "* everything" : target;
        chip.title = target === "*" ? `${src} may link to every group` : `toggle: may ${src} link to ${target}?`;
        chip.setAttribute("role", "button");
        chip.tabIndex = 0;
        act(chip, () => update(G.toggleRuleTarget(cfg, src, target)));
        row.appendChild(chip);
      }
      row.appendChild(rmBtn(`remove rule for ${src}`, () => update(G.removeRule(cfg, src))));
      form.appendChild(row);
    }
    const ruleless = G.rulelessGroups(cfg);
    if (ruleless.length) {
      const row = document.createElement("div");
      row.className = "grp-row";
      const sel = document.createElement("select");
      sel.className = "fit";
      sel.setAttribute("aria-label", "group to add a link rule for");
      for (const n of ruleless) sel.append(new Option(n, n));
      const btn = document.createElement("button");
      btn.className = "subtle";
      btn.textContent = "+ link rule";
      btn.addEventListener("click", () => update(G.addRule(cfg, sel.value)));
      row.appendChild(sel);
      row.appendChild(btn);
      form.appendChild(row);
    }
  }

  function renderForm() {
    form.innerHTML = "";
    const names = G.groupNames(cfg);
    renderGroupsAndTraits(names);
    renderFolderDefaults(names);
    renderLinkRules(names);
  }
  renderForm();

  section.querySelector("#toggleGroupsRaw").addEventListener("click", () => {
    const wrap = section.querySelector("#groupsRawWrap");
    const open = wrap.style.display === "none";
    wrap.style.display = open ? "" : "none";
    section.querySelector("#toggleGroupsRaw").textContent = open ? "hide raw groups.md" : "edit raw groups.md";
  });

  // Save the form (POST /api/groups/config) or the raw file (POST /api/groups).
  const wireSave = (btnSel, idleLabel, okMsg, failPrefix, path, payload) => {
    section.querySelector(btnSel).addEventListener("click", async () => {
      const btn = section.querySelector(btnSel);
      btn.textContent = "saving…";
      try {
        await api(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload()),
        });
        btn.textContent = "saved ✓";
        addMsg("assistant", okMsg);
        await afterSave();
      } catch (err) {
        btn.textContent = idleLabel;
        addMsg("assistant", failPrefix + err.message, true);
      }
    });
  };
  wireSave("#saveGroupsForm", "Save groups",
    "Link groups saved to groups.md — every note's group and the graph were re-resolved under the new rules.",
    "Couldn't save groups: ", "/api/groups/config", () => cfg);

  const violations = groupsCfg.violations ?? [];
  const vWrap = document.createElement("div");
  vWrap.className = "sg-violations";
  if (violations.length) {
    vWrap.innerHTML = `
        <div class="sg-label">rule violations (${violations.length})</div>
        <div class="sg-note" style="margin-top:0; margin-bottom:4px;">existing links your current rules forbid — nothing is removed automatically; click one to open the linking note</div>`;
    for (const v of violations) {
      const row = document.createElement("div");
      row.className = "violation-row";
      row.innerHTML = `${escHtml(v.source)} <span class="vg">(${escHtml(v.sourceGroup)})</span> → ${escHtml(v.target)} <span class="vg">(${escHtml(v.targetGroup)})</span>`;
      row.title = `open ${v.source}`;
      act(row, () => openNote(v.source));
      vWrap.appendChild(row);
    }
  } else {
    vWrap.innerHTML = `<div class="sg-note">no existing links violate the current rules ✓</div>`;
  }
  section.appendChild(vWrap);

  wireSave("#saveGroups", "Save raw groups.md",
    "Link groups saved — every note's group and the graph were re-resolved under the new rules.",
    "Couldn't save groups.md: ", "/api/groups", () => ({ content: section.querySelector("#groupsRaw").value }));

  return section;
}
