import Anthropic from "@anthropic-ai/sdk";
import { AIAdapter } from "./adapter.js";

export class ClaudeAdapter extends AIAdapter {
  /**
   * @param {object} opts
   * @param {import("@anthropic-ai/sdk").Anthropic} opts.client - an Anthropic
   *   client (transport). Callers own construction, so the API key comes from
   *   config, not from `process.env` read here (issue #10).
   * @param {string} [opts.model] - defaults to a current Claude model; confirm
   *   the right model string against Anthropic's docs before shipping, since
   *   these change.
   */
  constructor({ client, model } = {}) {
    super();
    if (!client) throw new Error("ClaudeAdapter requires a `client` (transport)");
    this.client = client;
    this.model = model ?? "claude-sonnet-4-6";
  }

  async generate(prompt) {
    const message = await this.client.messages.create({
      model: this.model,
      max_tokens: 2000,
      messages: [{ role: "user", content: prompt }],
    });

    const content = message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    return { content };
  }
}
