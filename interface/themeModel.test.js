import { test } from "node:test";
import assert from "node:assert/strict";
import { MODES, themeState } from "./themeModel.js";

const accents = { blue: "#00f", green: "#0f0" };

test("exactly the current mode and accent are active", () => {
  const s = themeState({ mode: "deep", accent: "green" }, accents);
  assert.deepEqual(s.modes.filter((m) => m.active).map((m) => m.mode), ["deep"]);
  assert.deepEqual(s.accents.filter((a) => a.active).map((a) => a.name), ["green"]);
});

test("every mode and accent gets a button, with its label and colour", () => {
  const s = themeState({ mode: "dark", accent: "blue" }, accents);
  assert.deepEqual(s.modes.map((m) => m.label), ["dark", "deep field", "paper"]);
  assert.equal(MODES.length, 3);
  assert.deepEqual(s.accents.map((a) => a.color), ["#00f", "#0f0"]);
});

test("an unknown mode or accent activates nothing", () => {
  const s = themeState({ mode: "???", accent: "nope" }, accents);
  assert.ok(s.modes.every((m) => !m.active));
  assert.ok(s.accents.every((a) => !a.active));
});
