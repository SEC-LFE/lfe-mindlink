// settingsController.js — the Settings controller (issue #8).
//
// Owns per-vault settings (provider, ollama host/model, revealed/hidden
// folders) and their persistence to <vault>/.mindlink/settings.json.
// Engine delegates; no settings policy lives in Engine.
import fs from "node:fs";
import path from "node:path";
import { loadSettings, saveSettings, SETTING_KEYS, BOOLEAN_SETTING_KEYS, PROVIDERS } from "./settings.js";
import { scanHiddenCandidates } from "./vault/walk.js";

export class Settings {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }

  getSettings() {
    return { ...this.ctx.settings };
  }

  /**
   * Update per-vault settings (provider, ollamaHost, ollamaModel,
   * claudeModel). Persisted to <vault>/.mindlink/settings.json and applied
   * immediately — the cached adapter is dropped so the next AI call uses the
   * new provider. Secrets (ANTHROPIC_API_KEY) stay in .env, never here.
   */
  updateSettings(patch) {
    const clean = {};
    for (const key of SETTING_KEYS) {
      const value = patch[key];
      if (value === undefined) continue;
      if (typeof value !== "string" || !value.trim()) throw new Error(`Setting "${key}" must be a non-empty string`);
      clean[key] = value.trim();
    }
    for (const key of BOOLEAN_SETTING_KEYS) {
      const value = patch[key];
      if (value === undefined) continue;
      if (typeof value !== "boolean") throw new Error(`Setting "${key}" must be a boolean`);
      clean[key] = value;
    }
    if (clean.provider && !PROVIDERS.includes(clean.provider.toLowerCase())) {
      throw new Error(`Unknown provider "${clean.provider}" (expected ${PROVIDERS.join(", ")})`);
    }
    if (clean.provider) clean.provider = clean.provider.toLowerCase();
    if (!Object.keys(clean).length) throw new Error(`Nothing to update (settable keys: ${[...SETTING_KEYS, ...BOOLEAN_SETTING_KEYS].join(", ")})`);

    const oldWatcher = this.ctx.settings.watcher;
    this.ctx.settings = { ...this.ctx.settings, ...clean };
    saveSettings(this.vaultPath, this.ctx.settings);

    // Watcher toggle: start/stop the watcher when the setting changes.
    if (clean.watcher !== undefined && clean.watcher !== oldWatcher) {
      if (clean.watcher) {
        this.ctx.engine.startWatcher();
      } else {
        this.ctx.engine.stopWatcher();
      }
    }

    this.ctx.invalidateAdapter(); // next AI call picks up the new provider/config
    return this.getSettings();
  }

  /**
   * Folders hidden vault-wide (shared via .mindlink/settings.json — travels
   * with the vault, unlike the interface's local-only additions).
   */
  setHiddenFolders(list) {
    this.ctx.settings.hiddenFolders = Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
    saveSettings(this.vaultPath, this.ctx.settings);
    return this.ctx.settings.hiddenFolders;
  }

  /**
   * Dot-folders explicitly un-hidden via "reveal system folders" — once
   * revealed, their notes are indexed like any other folder (recursive:
   * revealing a folder reveals its whole subtree, see vault/walk.js isRevealed).
   */
  setRevealedFolders(list) {
    this.ctx.settings.revealedFolders = Array.isArray(list) ? list.filter((p) => typeof p === "string") : [];
    saveSettings(this.vaultPath, this.ctx.settings);
    this.ctx.sync(); // pick newly-revealed folders' notes up into the index immediately
    return this.ctx.settings.revealedFolders;
  }

  /**
   * Explicit, opt-in scan for folders normally invisible to the vault walk
   * (dot-folders, plus real Windows-hidden folders) — candidates the user
   * can choose to reveal. Never run implicitly; the interface calls this
   * only when the user opens the "reveal system folders" picker.
   */
  listHiddenCandidates() {
    return scanHiddenCandidates(this.vaultPath);
  }
}
