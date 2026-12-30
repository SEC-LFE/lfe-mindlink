// vaultModel.js — the rules behind Settings > vault / hidden folders /
// system folders, with no DOM, no storage and no network.
// (The view is vaultView.js; the tests are vaultModel.test.js.)

// ---------------------------------------------------------------- vault roots
// Two saved choices (device root, personal vault); the engine's current vault
// says which one is active.

/**
 * Work out the two saved roots. Browser storage wins; otherwise the device
 * root falls back to the engine's home and the vault to the active vault.
 * `persistVault` tells the view to write the vault default back to storage
 * (the first time only — when nothing was saved yet).
 */
export function resolveRoots({ storedDevice, storedVault, home, activeVault }) {
  return {
    roots: { device: storedDevice || home || "", vault: storedVault || activeVault },
    persistVault: !storedVault,
  };
}

export const isDeviceRoot = (activeVault, roots) => activeVault === roots.device;

/** Button captions: the active choice shows a bullet. */
export function rootButtonLabels(onDevice) {
  return {
    device: onDevice ? "● device root" : "Use device root",
    vault: onDevice ? "Use personal vault" : "● personal vault",
  };
}

/** Status-bar chip text for the active root. */
export const rootChipText = (activeVault, roots) =>
  `vault: ${isDeviceRoot(activeVault, roots) ? "1 · device root" : "2 · personal vault"}`;

/** Trim and validate the "change paths" form; null = ignore the save. */
export function cleanRootPaths(device, vault) {
  const d = String(device ?? "").trim();
  const v = String(vault ?? "").trim();
  return d && v ? { device: d, vault: v } : null;
}

// -------------------------------------------------------------- hidden folders
// Hidden at two levels: vault (shared, .mindlink/settings.json) and local
// (this device, localStorage). The picker offers folders hidden at neither.

/** Every folder in the graph, sorted (copy — never reorders the source). */
export const sortedFolders = (folders) => (folders ?? []).slice().sort();

/** Folders still eligible for the "hide" picker. */
export function hideCandidates(allFolders, vaultHidden, localHidden) {
  const hidden = new Set([...vaultHidden, ...localHidden]);
  return sortedFolders(allFolders).filter((f) => !hidden.has(f));
}

export const withoutFolder = (list, key) => list.filter((k) => k !== key);
export const withFolder = (list, key) => [...list, key];

// ------------------------------------------------------------ system folders
// Dot-folders are never indexed unless revealed; revealing is a saved list.

/** The list to save when a candidate chip is clicked: toggles membership. */
export function toggleRevealed(revealed, folder) {
  const list = [...revealed];
  return list.includes(folder) ? list.filter((f) => f !== folder) : [...list, folder];
}

/** Chip look for a candidate folder. */
export function revealChip(revealed, folder) {
  const on = revealed.has(folder);
  return {
    on,
    title: on ? "click to hide again" : "click to reveal (indexes its notes)",
  };
}
