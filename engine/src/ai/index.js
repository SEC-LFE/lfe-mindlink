// Adapter factory: the single place the engine picks an AI backend
// (plan Section 3 "AI backend" — swapping providers is a config change).
import { ClaudeAdapter } from "./claude.js";
import { MockAdapter } from "./mock.js";

/**
 * @param {string} [provider] - "claude" (default) | "ollama" | "mock";
 *   falls back to the MINDLINK_PROVIDER env var (legacy VAULTMIND_PROVIDER
 *   still honored).
 * @param {object} [opts] - per-vault settings (ollamaHost, ollamaModel,
 *   claudeModel), typically from core/settings.js.
 * @returns {import("./adapter.js").AIAdapter}
 */
export async function getAdapter(provider, opts = {}) {
  const name = (provider ?? process.env.MINDLINK_PROVIDER ?? process.env.VAULTMIND_PROVIDER ?? "claude").toLowerCase();
  switch (name) {
    case "claude":
      return new ClaudeAdapter({ model: opts.claudeModel });
    case "ollama": {
      const { OllamaAdapter } = await import("./ollama.js");
      return new OllamaAdapter({ baseUrl: opts.ollamaHost, model: opts.ollamaModel });
    }
    case "mock":
      return new MockAdapter();
    default:
      throw new Error(`Unknown AI provider "${name}" (expected claude, ollama, or mock)`);
  }
}
