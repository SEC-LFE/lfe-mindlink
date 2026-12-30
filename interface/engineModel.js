// engineModel.js — the rules and wording behind Settings > AI provider,
// filesystem watcher, engine and maintenance, with no DOM and no network.
// (View: engineView.js. Tests: engineModel.test.js.)

// ---------------------------------------------------------------- AI provider
export const PROVIDERS = ["claude", "ollama", "mock"];

/** Which inputs a provider needs, and the note shown under them. */
export function providerForm(provider) {
  if (provider === "ollama") {
    return { fields: ["ollamaHost", "ollamaModel"], note: "needs a running Ollama with the model pulled" };
  }
  if (provider === "claude") {
    return { fields: ["claudeModel"], note: "API key is read from ANTHROPIC_API_KEY in .env — never stored here" };
  }
  return { fields: [], note: "mock is a deterministic offline stub for testing" };
}

/**
 * The settings patch to POST: the provider plus only the fields its form
 * shows (so switching to mock never resends a stale host or model).
 * `values` holds whatever the visible inputs currently contain.
 */
export function providerPatch(provider, values) {
  const patch = { provider };
  for (const f of providerForm(provider).fields) {
    if (values[f] !== undefined) patch[f] = values[f];
  }
  return patch;
}

export const providerSavedMessage = (provider) =>
  `AI provider set to ${provider} (saved in the vault's .mindlink/settings.json, applies to the next AI request).`;

// -------------------------------------------------------------------- watcher
export const watcherMessage = (enabled) => `Filesystem watcher ${enabled ? "enabled" : "disabled"}.`;

// ---------------------------------------------------------- engine operations
export const syncLabel = (r) => `synced: ${r.notes} notes, ${r.links} links`;

export function folderIndexMessage(r) {
  return (
    `Folder indexing: ${r.queued.length} new index(es) queued for approval, ` +
    `${r.updated.length} refreshed in place, ${r.skipped.length} hand-written one(s) left alone` +
    (r.errors.length ? `, ${r.errors.length} error(s)` : "") +
    `. New indexes are new files — approve them from the Approvals tab (batch approve works).`
  );
}

export const embedMessage = (r) =>
  r.unavailable
    ? "Embeddings unavailable on this build — the linker falls back to tag/keyword scoring."
    : `Embeddings up to date: ${r.updated} of ${r.total} note(s) (re)computed.`;

// ---------------------------------------------------------------- maintenance
export const WIPE_CONFIRM =
  "Delete ALL notes and generated files? This cannot be undone and will leave the vault empty.";

export const wipeMessage = (r) =>
  `Reset complete — removed ${r.removed.length} file(s). The vault is now empty but the app is still configured.`;

/** "12 notes · 34 links" line of the engine card. */
export const indexLine = (counts) => `${counts.notes} notes · ${counts.links} links`;
