// Prompt templates for the AI adapter. Kept provider-neutral so any backend
// behind AIAdapter sees the same instructions (plan Section 3, Section 7
// "provider switching").

export function notebookPrompt({ topic, folders }) {
  const topicSafe = String(topic).trim();
  const folderList = Array.isArray(folders) ? folders.join(", ") : String(folders ?? "");
  return `You are LFE Mindlink, generating a small connected notebook in an Obsidian vault.

Create a 3-note mini notebook about: ${topicSafe}. Do not repeat the same structure in every note. Use concrete, note-worthy sections, not generic filler.

General output rules:
- Wrap the full notebook in one fenced JSON block labeled notebook and no prose outside it:
  \`\`\`notebook
  <JSON>
  \`\`\`
- The JSON shape is:
  {
    "topic": "<short topic for the notebook>",
    "folder": "best-fitting folder from: ${folderList}",
    "notes": [
      {
        "title": "<short note title>",
        "tags": ["topic-tag", ...],
        "content_md": "# Title\\n\\nFeatured concrete content with ## sections, facts, and a few [[wikilinks]] to other notes."
      }
    ]
  }
- You MUST wire the notes together explicitly in content_md using [[wikilinks]] between the generated notes.
- Each note should have a distinct angle: overview, practical how-to/implementation, tradeoffs/limitations/criticism, or source notes. Do not repeat the same angle 3 times.
- Frontmatter is omitted from content_md; the engine adds YAML externally.
- Each note must be useful on its own even without reading the others.
- Output ONLY the notebook JSON block. No explanation.`;
}
export function draftNotePrompt({ description, folders, existingNotes, today, template = null }) {
  const noteList = existingNotes
    .map((n) => `- ${n.path} — "${n.title}" — tags: ${n.tags.join(", ") || "(none)"}`)
    .join("\n");

  // Issue #47: an optional structure template (from .mindlink/templates/) is
  // injected verbatim as guidance — frontmatter defaults, {{placeholder}}
  // markers, and <!-- ai-instructions --> comments all travel through.
  const templateBlock = template
    ? `

STRUCTURE TEMPLATE (follow this layout; use its frontmatter defaults unless the request says otherwise, fill every {{placeholder}} with concrete content, and obey any <!-- ai-instructions --> comment):
${template}`
    : "";

  return `You are LFE Mindlink, drafting a new note for an Obsidian vault.

Write a complete, well-structured Markdown note about the request below.

Rules:
- Begin with YAML frontmatter delimited by --- lines containing exactly these keys:
  title: a short descriptive title
  tags: a YAML list of 2-4 lowercase kebab-case tags
  created: ${today}
  folder: the single best-fitting existing folder from: ${folders.join(", ")}
- After the frontmatter: one "# <title>" heading, then genuinely useful content organized under ## sections.
- Do NOT include any [[wikilinks]] — linking is proposed separately by the engine.
- Output ONLY the raw markdown file content. No commentary, no code fences.
${template ? "- A structure template is provided below: follow its body outline, keep its frontmatter defaults (title/tags/folder/group) unless the user request overrides them, replace {{placeholder}} markers with concrete content, and treat <!-- ai-instructions --> comments as instructions to honor." : ""}
Existing notes in the vault (for context only):
${noteList || "(vault is empty)"}

USER REQUEST: ${description}${templateBlock}`;
}

export function editNotePrompt({ path, content, instruction }) {
  return `You are LFE Mindlink, editing an existing note in an Obsidian vault.

File: ${path}
Current full content:
<<<NOTE
${content}
NOTE>>>

Apply this instruction: ${instruction}

Rules:
- Return the COMPLETE revised file content, not a diff or excerpt.
- Preserve the YAML frontmatter (only change title/tags if the instruction asks for it).
- Preserve all existing [[wikilinks]] unless the instruction says otherwise.
- Output ONLY the raw markdown file content. No commentary, no code fences.`;
}

/**
 * Phase 4 (plan Section 5): "run existing files through the same
 * drafting/linking pipeline: extract content, summarize into a proper note,
 * propose links, queue for approval." This is the summarization step — the
 * rest (linking, queueing) reuses the exact same code path as addNote().
 */
export function ingestNotePrompt({ sourceName, rawContent, folders, existingNotes, today }) {
  const noteList = existingNotes
    .map((n) => `- ${n.path} — "${n.title}" — tags: ${n.tags.join(", ") || "(none)"}`)
    .join("\n");

  return `You are LFE Mindlink, importing an existing file into an Obsidian vault.

The file below was NOT written for this vault — it's a messy external document
(old notes, a text dump, etc.). Read it and produce a clean, well-structured
Markdown note that captures its useful content, in your own organized words —
don't just reformat it verbatim.

Rules:
- Begin with YAML frontmatter delimited by --- lines containing exactly these keys:
  title: a short descriptive title
  tags: a YAML list of 2-4 lowercase kebab-case tags
  created: ${today}
  source: ${sourceName}
  folder: the single best-fitting existing folder from: ${folders.join(", ")}
- After the frontmatter: one "# <title>" heading, then genuinely useful content organized under ## sections.
- Do NOT include any [[wikilinks]] — linking is proposed separately by the engine.
- Output ONLY the raw markdown file content. No commentary, no code fences.

Existing notes in the vault (for context only):
${noteList || "(vault is empty)"}

SOURCE FILE (${sourceName}):
<<<SOURCE
${rawContent}
SOURCE>>>`;
}

export function chatIntentPrompt({ message, existingNotes }) {
  const noteList = existingNotes.map((n) => `- ${n.path} — "${n.title}"`).join("\n");

  return `You route requests for LFE Mindlink, an assistant managing an Obsidian vault.
Classify the user's message and respond with ONLY minified JSON (no code fences, no prose):

- New note wanted:        {"action":"add","description":"<what to write about>"}
- Change an existing note: {"action":"edit","path":"<one path from the list>","instruction":"<what to change>"}
- Anything else:          {"action":"chat","reply":"<short helpful answer>"}

Notes currently in the vault:
${noteList || "(vault is empty)"}

User message: ${message}`;
}
