// Adapter factory: the single place the engine picks an AI backend
// (plan Section 3 "AI backend" — swapping providers is a config change).
// This is where transports are built from config/env (issue #10): the concrete
// adapters accept their transport in the constructor and never read `process.env`
// themselves, so they're unit-testable without mutating the environment.
import Anthropic from "@anthropic-ai/sdk";
import { ClaudeAdapter } from "./claude.js";
import { MockAdapter } from "./mock.js";

/**
 * @param {string} [provider] - "claude" (default) | "ollama" | "mock";
 *   falls back to the MINDLINK_PROVIDER env var (legacy VAULTMIND_PROVIDER
 *   still honored).
 * @param {object} [opts] - per-vault settings (ollamaHost, ollamaModel,
 *   claudeModel, claudeApiKey), typically from core/settings.js.
 * @returns {import("./adapter.js").AIAdapter}
 */
export async function getAdapter(provider, opts = {}) {
  const name = (provider ?? process.env.MINDLINK_PROVIDER ?? process.env.VAULTMIND_PROVIDER ?? "claude").toLowerCase();
  switch (name) {
    case "claude":
      // Transport (Anthropic client) built here from config/env, not inside
      // ClaudeAdapter — keeps the adapter free of process.env reads.
      return new ClaudeAdapter({
        client: new Anthropic({ apiKey: opts.claudeApiKey ?? process.env.ANTHROPIC_API_KEY }),
        model: opts.claudeModel,
      });
    case "ollama": {
      const { OllamaAdapter } = await import("./ollama.js");
      return new OllamaAdapter({
        baseUrl: opts.ollamaHost ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434",
        model: opts.ollamaModel ?? process.env.OLLAMA_MODEL ?? "llama3.1",
      });
    }
    case "mock":
      return new MockAdapter();
    default:
      throw new Error(`Unknown AI provider "${name}" (expected claude, ollama, or mock)`);
  }
}
