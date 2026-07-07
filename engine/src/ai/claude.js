import Anthropic from "@anthropic-ai/sdk";
import { AIAdapter } from "./adapter.js";

export class ClaudeAdapter extends AIAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.apiKey - reads from ANTHROPIC_API_KEY env var if omitted
   * @param {string} [opts.model] - defaults to a current Claude model; confirm the
   *   right model string against Anthropic's docs before shipping, since these change.
   */
  constructor({ apiKey, model } = {}) {
    super();
    this.client = new Anthropic({ apiKey: apiKey ?? process.env.ANTHROPIC_API_KEY });
    this.model = model ?? "claude-sonnet-4-6";
  }

  async generate(prompt, context = {}) {
    const message = await this.client.messages.create({
      model: this.model,
      max_tokens: 2000,
      messages: [{ role: "user", content: prompt }],
    });

    const content = message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    return { content, provider: "claude" };
  }
}
