// themeView.js — Settings > "theme" (interface-local, works with the engine
// offline). `theme` is the app's live theme object (assigning .mode/.accent
// applies it); `accents` maps accent names to colours.

import { MODES, themeState } from "./themeModel.js";

export function createThemeSection({ theme, accents }) {
  const group = document.createElement("div");
  group.className = "settings-group";
  group.innerHTML = `
    <div class="sg-label">theme</div>
    <div class="theme-row">
      ${MODES.map((m) => `<button class="ub mode" data-mode="${m.mode}">${m.label}</button>`).join("\n      ")}
    </div>
    <div class="theme-row">
      ${Object.entries(accents).map(([name, color]) =>
        `<button class="ub swatch" data-accent="${name}" title="${name}" aria-label="accent: ${name}" style="background:${color}"></button>`).join("")}
    </div>`;
  const sync = () => {
    const st = themeState(theme, accents);
    group.querySelectorAll(".mode").forEach((el) => {
      const on = st.modes.find((m) => m.mode === el.dataset.mode)?.active ?? false;
      el.classList.toggle("active", on);
      el.setAttribute("aria-pressed", String(on));
    });
    group.querySelectorAll(".swatch").forEach((el) => {
      const on = st.accents.find((a) => a.name === el.dataset.accent)?.active ?? false;
      el.classList.toggle("active", on);
      el.setAttribute("aria-pressed", String(on));
    });
  };
  group.querySelectorAll(".mode").forEach((el) =>
    el.addEventListener("click", () => { theme.mode = el.dataset.mode; sync(); }));
  group.querySelectorAll(".swatch").forEach((el) =>
    el.addEventListener("click", () => { theme.accent = el.dataset.accent; sync(); }));
  sync();
  return group;
}
