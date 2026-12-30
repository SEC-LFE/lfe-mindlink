// themeModel.js — the Settings > theme choices and which one is active.
// (View: themeView.js. Tests: themeModel.test.js.)

export const MODES = [
  { mode: "dark", label: "dark" },
  { mode: "deep", label: "deep field" },
  { mode: "light", label: "paper" },
];

/** Active/pressed state of every button for the current theme. */
export function themeState(theme, accents) {
  return {
    modes: MODES.map((m) => ({ ...m, active: m.mode === theme.mode })),
    accents: Object.entries(accents).map(([name, color]) => ({ name, color, active: name === theme.accent })),
  };
}
