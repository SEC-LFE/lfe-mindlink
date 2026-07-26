// Per-vault runtime settings, stored as plain JSON in the vault's own
// .mindlink/ folder (next to the SQLite index). Same philosophy as the rest
// of the system: a visible file on disk, not hidden app state. Secrets do NOT
// go here — ANTHROPIC_API_KEY stays in .env / the environment.
import fs from "node:fs";
import path from "node:path";

const SETTINGS_FILE = "settings.json";

export const SETTING_KEYS = ["provider", "ollamaHost", "ollamaModel", "claudeModel"];
// Folder lists, vault-relative paths ("" = root). Separate from SETTING_KEYS
// Boolean keys: stored as booleans in settings.json, handled separately
// from SETTING_KEYS (which are string-only).
export const BOOLEAN_SETTING_KEYS = ["watcher"];
export const PROVIDERS = ["claude", "ollama", "mock"];

export function defaultSettings() {
  return {
    // Env vars remain the launch-time defaults; settings.json overrides them
    // once the user changes something from the interface or `config` CLI.
    provider: (process.env.MINDLINK_PROVIDER ?? process.env.VAULTMIND_PROVIDER ?? "claude").toLowerCase(),
    ollamaHost: process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434",
    ollamaModel: process.env.OLLAMA_MODEL ?? "llama3.1",
    claudeModel: "claude-sonnet-4-6",
    // Folders hidden vault-wide (shared via settings.json, travels with the
    // vault). The interface unions this with its own local-only hides.
    hiddenFolders: [],
    // Dot-folders explicitly un-hidden ("reveal system folders") — once
    // revealed, their notes are indexed like any other folder.
    revealedFolders: [],
    // Issue #36: filesystem watcher. Default false (opt-in — no surprise
    // writes). Serve enables it unless --no-watch.
    watcher: false,
  };
}

function settingsPath(vaultPath) {
  return path.join(vaultPath, ".mindlink", SETTINGS_FILE);
}

function cleanFolderList(list) {
  return Array.isArray(list)
    ? [...new Set(list.filter((p) => typeof p === "string").map((p) => p.replace(/^\/+|\/+$/g, "")))].sort()
    : [];
}

export function loadSettings(vaultPath) {
  const defaults = defaultSettings();
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(vaultPath), "utf-8"));
    const merged = { ...defaults };
    for (const key of SETTING_KEYS) {
      if (typeof raw[key] === "string" && raw[key].trim()) merged[key] = raw[key].trim();
    }
    for (const key of BOOLEAN_SETTING_KEYS) {
      if (typeof raw[key] === "boolean") merged[key] = raw[key];
    }
    for (const key of ARRAY_SETTING_KEYS) {
      if (raw[key] !== undefined) merged[key] = cleanFolderList(raw[key]);
    }
    return merged;
  } catch {
    return defaults;
  }
}

export function saveSettings(vaultPath, settings) {
  const file = settingsPath(vaultPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const out = {};
  for (const key of SETTING_KEYS) if (settings[key] !== undefined) out[key] = settings[key];
  for (const key of BOOLEAN_SETTING_KEYS) if (settings[key] !== undefined) out[key] = settings[key];
  for (const key of ARRAY_SETTING_KEYS) out[key] = cleanFolderList(settings[key]);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n", "utf-8");
  return out;
}
