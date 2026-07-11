/**
 * Provider-agnostic AI adapter.
 *
 * Every backend (Claude, a local model via Ollama, etc.) implements this same
 * shape so the rest of the engine never knows which provider is active.
 * See plan Section 3 ("AI backend") and Section 9.1.
 *
 * @typedef {Object} GenerateResult
 * @property {string} content - raw generated text (markdown, for note drafts)
 *
 * The single method is `generate(prompt)`. The engine reads only `content`;
 * there is no `provider` field (issue #10 — the engine never branched on it)
 * and no `context` param (issue #10 — it was never passed or read).
 */
export class AIAdapter {
  async generate(_prompt) {
    throw new Error("generate() must be implemented by a concrete adapter");
  }
}
