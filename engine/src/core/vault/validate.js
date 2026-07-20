// Validation boundary for parsed notes, called at the engine indexing edge.
// LENIENT: only catches clearly broken shapes. Never throws — returns a result
// object so the caller can skip (not crash) on malformed notes.

/**
 * @param {{path?: unknown, title?: unknown, tags?: unknown, created?: unknown, content?: unknown, body?: unknown}} parsed
 * @param {string} relPath
 * @returns {{ok: true} | {ok: false, errors: string[]}}
 */
export function validateNote(parsed, relPath) {
  const errors = [];
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, errors: [`note ${relPath} is not an object`] };
  }
  if (typeof parsed.path !== "string") {
    errors.push(`missing string 'path' (${relPath})`);
  }
  if (typeof parsed.content !== "string") {
    errors.push(`missing string 'content' (${relPath})`);
  }
  if (parsed.tags !== undefined && !Array.isArray(parsed.tags) && typeof parsed.tags !== "string") {
    errors.push(`'tags' must be an array or string (${relPath})`);
  }
  if (parsed.created !== undefined && typeof parsed.created !== "string" && typeof parsed.created !== "number") {
    errors.push(`'created' must be a string or number (${relPath})`);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}
