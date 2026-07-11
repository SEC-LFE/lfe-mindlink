// Second real AIAdapter backend (plan Section 5, Phase 3): a local model via
// Ollama's REST API. Exists to prove the adapter abstraction holds up — the
// engine never knows which provider is active.
import { AIAdapter } from "./adapter.js";

export class OllamaAdapter extends AIAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.baseUrl  - the Ollama base URL (transport target).
   * @param {Function} [opts.fetch] - injected fetch (transport); defaults to
   *   the global fetch so callers can supply a mock for tests (issue #10).
   * @param {string} [opts.model]   - model name to request.
   */
  constructor({ baseUrl, fetch, model } = {}) {
    super();
    if (!baseUrl) throw new Error("OllamaAdapter requires a `baseUrl`");
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetch = fetch ?? globalThis.fetch;
    this.model = model;
  }

  async generate(prompt) {
    const res = await this.fetch(`${this.baseUrl}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: this.model, prompt, stream: false }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Ollama request failed (${res.status}): ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    return { content: data.response ?? "" };
  }
}
