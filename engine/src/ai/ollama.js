// Second real AIAdapter backend (plan Section 5, Phase 3): a local model via
// Ollama's REST API. Exists to prove the adapter abstraction holds up — the
// engine never knows which provider is active.
import { AIAdapter } from "./adapter.js";

export class OllamaAdapter extends AIAdapter {
  /**
   * @param {object} [opts]
   * @param {string} [opts.baseUrl] - defaults to OLLAMA_HOST or localhost:11434
   * @param {string} [opts.model]   - defaults to OLLAMA_MODEL or "llama3.1"
   */
  constructor({ baseUrl, model } = {}) {
    super();
    this.baseUrl = (baseUrl ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434").replace(/\/$/, "");
    this.model = model ?? process.env.OLLAMA_MODEL ?? "llama3.1";
  }

  async generate(prompt, context = {}) {
    const res = await fetch(`${this.baseUrl}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: this.model, prompt, stream: false }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Ollama request failed (${res.status}): ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    return { content: data.response ?? "", provider: "ollama" };
  }
}
