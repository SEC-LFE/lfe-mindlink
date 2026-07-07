// Deterministic offline adapter for testing the engine loop without any API
// key or local model. Never selected by default — only via MINDLINK_PROVIDER=mock.
// This also satisfies plan Section 7's ask for a way to exercise the same
// prompts against multiple backends.
import { AIAdapter } from "./adapter.js";

function titleCase(s) {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

const STOP = new Set("a an and the for with about on of in to add create write note my".split(" "));

export class MockAdapter extends AIAdapter {
  async generate(prompt) {
    let content;
    if (prompt.includes("drafting a new note")) content = this.#draft(prompt);
    else if (prompt.includes("importing an existing file")) content = this.#ingest(prompt);
    else if (prompt.includes("editing an existing note")) content = this.#edit(prompt);
    else if (prompt.includes("route requests")) content = this.#route(prompt);
    else content = "Mock response.";
    return { content, provider: "mock" };
  }

  #draft(prompt) {
    const description = prompt.match(/USER REQUEST: ([\s\S]+)$/)?.[1].trim() ?? "untitled";
    const folders = (prompt.match(/existing folder from: (.+)/)?.[1] ?? "Concepts").split(", ");
    const today = prompt.match(/created: (\S+)/)?.[1] ?? new Date().toISOString().slice(0, 10);
    const words = description.toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 2 && !STOP.has(w));
    const tags = [...new Set(words)].slice(0, 3);
    const title = titleCase(words.slice(0, 5).join(" ") || "Untitled");
    const folder = folders.includes("Concepts") ? "Concepts" : folders[0];
    return [
      "---",
      `title: ${title}`,
      `tags: [${tags.join(", ")}]`,
      `created: ${today}`,
      `folder: ${folder}`,
      "---",
      "",
      `# ${title}`,
      "",
      `Mock draft covering: ${description}`,
      "",
      "## Overview",
      "",
      `Deterministic placeholder content about ${words.join(", ")}.`,
    ].join("\n");
  }

  #ingest(prompt) {
    const sourceName = prompt.match(/SOURCE FILE \((.+?)\):/)?.[1] ?? "unknown";
    const raw = prompt.match(/<<<SOURCE\n([\s\S]*?)\nSOURCE>>>/)?.[1] ?? "";
    const folders = (prompt.match(/existing folder from: (.+)/)?.[1] ?? "Concepts").split(", ");
    const today = prompt.match(/created: (\S+)/)?.[1] ?? new Date().toISOString().slice(0, 10);
    const base = sourceName.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();
    const words = base.toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 2 && !STOP.has(w));
    const tags = [...new Set(words)].slice(0, 3);
    const title = titleCase(base || "Imported Note");
    const folder = folders.includes("Concepts") ? "Concepts" : folders[0];
    const excerpt = raw.trim().slice(0, 200) || "(empty source file)";
    return [
      "---",
      `title: ${title}`,
      `tags: [${tags.join(", ")}]`,
      `created: ${today}`,
      `source: ${sourceName}`,
      `folder: ${folder}`,
      "---",
      "",
      `# ${title}`,
      "",
      `Mock summary imported from \`${sourceName}\`.`,
      "",
      "## Excerpt",
      "",
      excerpt,
    ].join("\n");
  }

  #edit(prompt) {
    const content = prompt.match(/<<<NOTE\n([\s\S]*?)\nNOTE>>>/)?.[1] ?? "";
    const instruction = prompt.match(/Apply this instruction: (.+)/)?.[1] ?? "";
    // Supports: replace "x" with "y"  (and the "x" -> "y" arrow form)
    const rep =
      instruction.match(/replace ["'“]?(.+?)["'”]? with ["'“]?(.+?)["'”]?$/i) ??
      instruction.match(/["'“]?(.+?)["'”]?\s*(?:->|→)\s*["'“]?(.+?)["'”]?$/);
    if (rep) return content.split(rep[1]).join(rep[2]);
    return `${content.trimEnd()}\n\n- (mock edit) ${instruction}\n`;
  }

  #route(prompt) {
    const message = prompt.match(/User message: ([\s\S]+)$/)?.[1].trim() ?? "";
    const paths = [...prompt.matchAll(/^- (\S+\.md) —/gm)].map((m) => m[1]);
    const lower = message.toLowerCase();
    const mentioned = paths.find((p) => lower.includes(p.replace(/\.md$/, "").split("/").pop().toLowerCase()));
    if (/\b(fix|edit|change|update|replace|append)\b/.test(lower) && mentioned) {
      return JSON.stringify({ action: "edit", path: mentioned, instruction: message });
    }
    if (/\b(add|create|write|draft|new)\b/.test(lower)) {
      return JSON.stringify({ action: "add", description: message });
    }
    return JSON.stringify({ action: "chat", reply: "Mock: try 'add a note about …' or 'fix … in <note>'." });
  }
}
