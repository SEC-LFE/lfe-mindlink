/**
 * Provider-agnostic AI adapter.
 *
 * Every backend (Claude, a local model via Ollama, etc.) implements this same
 * shape so the rest of the engine never knows which provider is active.
 * See plan Section 3 ("AI backend") and Section 9.1.
 *
 * @typedef {Object} GenerateResult
 * @property {string} content   - raw generated text (markdown, for note drafts)
 * @property {string} provider  - which backend produced this, e.g. "claude"
 */

/**
 * @interface
 * generate(prompt: string, context?: object) -> Promise<GenerateResult>
 */
export class AIAdapter {
  async generate(_prompt, _context) {
    throw new Error("generate() must be implemented by a concrete adapter");
  }
}
