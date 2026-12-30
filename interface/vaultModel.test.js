import { test } from "node:test";
import assert from "node:assert/strict";
import * as V from "./vaultModel.js";

test("roots: saved values win; device falls back to home, vault to the active vault", () => {
  assert.deepEqual(
    V.resolveRoots({ storedDevice: "/d", storedVault: "/v", home: "/h", activeVault: "/a" }),
    { roots: { device: "/d", vault: "/v" }, persistVault: false },
  );
  assert.deepEqual(
    V.resolveRoots({ storedDevice: null, storedVault: null, home: "/h", activeVault: "/a" }),
    { roots: { device: "/h", vault: "/a" }, persistVault: true },
  );
  assert.equal(V.resolveRoots({ storedDevice: "", storedVault: "", home: "", activeVault: "/a" }).roots.device, "");
});

test("only a missing vault choice is written back to storage", () => {
  assert.equal(V.resolveRoots({ storedVault: "/v", activeVault: "/a" }).persistVault, false);
  assert.equal(V.resolveRoots({ storedVault: "", activeVault: "/a" }).persistVault, true);
});

test("the active root decides the bullet, the chip and isDeviceRoot", () => {
  const roots = { device: "/d", vault: "/d/mine" };
  assert.equal(V.isDeviceRoot("/d", roots), true);
  assert.equal(V.isDeviceRoot("/d/mine", roots), false);
  assert.deepEqual(V.rootButtonLabels(true), { device: "● device root", vault: "Use personal vault" });
  assert.deepEqual(V.rootButtonLabels(false), { device: "Use device root", vault: "● personal vault" });
  assert.equal(V.rootChipText("/d", roots), "vault: 1 · device root");
  assert.equal(V.rootChipText("/other", roots), "vault: 2 · personal vault");
});

test("path form: trimmed, and both paths are required", () => {
  assert.deepEqual(V.cleanRootPaths("  /d ", " /v"), { device: "/d", vault: "/v" });
  assert.equal(V.cleanRootPaths("", "/v"), null);
  assert.equal(V.cleanRootPaths("/d", "   "), null);
  assert.equal(V.cleanRootPaths(undefined, undefined), null);
});

test("hide picker: sorted, and excludes folders hidden at either level", () => {
  const all = ["Work", "Archive", "Journal", "Work/Clients"];
  assert.deepEqual(V.hideCandidates(all, ["Archive"], ["Journal"]), ["Work", "Work/Clients"]);
  assert.deepEqual(V.hideCandidates(all, [], []), ["Archive", "Journal", "Work", "Work/Clients"]);
  assert.deepEqual(V.hideCandidates(undefined, [], []), []);
});

test("sortedFolders does not reorder its input", () => {
  const all = ["b", "a"];
  V.sortedFolders(all);
  assert.deepEqual(all, ["b", "a"]);
});

test("hide / un-hide a folder keep the other entries and the input intact", () => {
  const list = ["a", "b"];
  assert.deepEqual(V.withFolder(list, "c"), ["a", "b", "c"]);
  assert.deepEqual(V.withoutFolder(list, "a"), ["b"]);
  assert.deepEqual(list, ["a", "b"]);
});

test("revealing toggles membership in the saved list", () => {
  const revealed = new Set([".obsidian"]);
  assert.deepEqual(V.toggleRevealed(revealed, ".git"), [".obsidian", ".git"]);
  assert.deepEqual(V.toggleRevealed(revealed, ".obsidian"), []);
  assert.deepEqual([...revealed], [".obsidian"]);
});

test("reveal chip: on/off look and tooltip", () => {
  const revealed = new Set([".git"]);
  assert.deepEqual(V.revealChip(revealed, ".git"), { on: true, title: "click to hide again" });
  assert.deepEqual(V.revealChip(revealed, ".x"), { on: false, title: "click to reveal (indexes its notes)" });
});
