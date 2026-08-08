// Issue #47 acceptance test: Templates sub-controller CRUD + draftNotePrompt
// template injection.
//
// Coverage mapped to the issue's acceptance list:
//   - templates stored as .md files in <vault>/.mindlink/templates/
//   - listTemplates / getTemplate / createTemplate / deleteTemplate
//   - template format: frontmatter defaults (title/tags/folder/group) +
//     body with {{placeholder}} markers + <!-- ai-instructions --> comments
//   - draftNotePrompt(template) injects the template content as guidance
//   - engine.addNote(description, { template }) passes the template through
//     to the adapter prompt
//   - API contract routes exist (matchRoute)
//
// Run:  npm --workspace engine run test   (or node --test src/core/templates.test.js)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { draftNotePrompt } from "./prompts.js";
import { matchRoute } from "../api-contract.js";
import { fileURLToPath } from "node:url";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-templates-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Index");
mkdir("Concepts");
w("Index/index.md", "# Index\n");
w("Concepts/a.md", "---\ntitle: A\ntags: [alpha]\n---\n# A\n");
w("groups.md", "default: public\n");

// Adapter that captures the last prompt so we can assert template injection.
let lastPrompt = null;
const ADAPTER = {
  generate: async (prompt) => {
    lastPrompt = prompt;
    return { content: "---\ntitle: From Template\ntags: [meeting]\n---\n# From Template\nBody.\n" };
  },
  embed: async () => [0],
};

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };
const engine = new Engine(root, { adapter: ADAPTER });
engine.sync();

// --- CRUD: create -> list -> get -> delete -------------------------------
{
  const tpl = [
    "---",
    "title: Meeting notes",
    "tags: [meetings]",
    "folder: Projects",
    "group: public",
    "---",
    "# {{title}}",
    "",
    "## Attendees",
    "{{attendees}}",
    "",
    "<!-- ai-instructions -->",
    "Keep each section to five bullet points.",
    "",
  ].join("\n");

  const created = engine.createTemplate("meeting", tpl);
  assert.equal(created.name, "meeting", "create returns name");
  const file = path.join(root, ".mindlink", "templates", "meeting.md");
  assert.ok(fs.existsSync(file), "template written as .md under .mindlink/templates");
  ok("createTemplate writes <vault>/.mindlink/templates/<name>.md");

  const listed = engine.listTemplates();
  assert.deepEqual(listed, ["meeting"], "listTemplates returns sorted names without .md");
  ok("listTemplates");

  const got = engine.getTemplate("meeting");
  assert.equal(got.name, "meeting", "get returns name");
  assert.equal(got.frontmatter.title, "Meeting notes", "frontmatter title parsed");
  assert.deepEqual(got.frontmatter.tags, ["meetings"], "frontmatter tags parsed as list");
  assert.equal(got.frontmatter.folder, "Projects", "frontmatter folder parsed");
  assert.equal(got.frontmatter.group, "public", "frontmatter group parsed");
  assert.ok(got.body.includes("{{title}}"), "body keeps {{placeholder}} markers");
  assert.ok(got.content.includes("<!-- ai-instructions -->"), "ai-instructions comment travels");
  ok("getTemplate parses frontmatter defaults + placeholder body + ai-instructions");

  // Replace (create again) updates content.
  engine.createTemplate("meeting", "# Only body now\n");
  assert.equal(engine.getTemplate("meeting").body, "# Only body now\n", "createTemplate replaces");
  ok("createTemplate replaces existing");

  // Name validation: traversal and junk rejected.
  assert.throws(() => engine.createTemplate("../evil", "# x\n"), /Invalid template name/);
  assert.throws(() => engine.getTemplate("nope"), /No such template/);
  ok("invalid names and missing templates rejected");

  const deleted = engine.deleteTemplate("meeting");
  assert.equal(deleted.removed, true, "delete returns removed flag");
  assert.ok(!fs.existsSync(file), "template file gone after delete");
  assert.throws(() => engine.deleteTemplate("meeting"), /No such template/);
  assert.deepEqual(engine.listTemplates(), [], "empty after delete");
  ok("deleteTemplate removes the file");
}

// --- prompt injection: draftNotePrompt(template) --------------------------
{
  const tpl = [
    "---",
    "title: Meeting notes",
    "tags: [meetings]",
    "---",
    "# {{title}}",
    "",
    "<!-- ai-instructions -->",
    "Keep each section to five bullet points.",
    "",
  ].join("\n");

  const withTpl = draftNotePrompt({
    description: "Write a meeting note",
    folders: ["Projects"],
    existingNotes: [],
    today: "2026-08-08",
    template: tpl,
  });
  assert.ok(withTpl.includes("STRUCTURE TEMPLATE"), "template section labelled");
  assert.ok(withTpl.includes("{{title}}"), "placeholder markers injected");
  assert.ok(withTpl.includes("ai-instructions"), "ai-instructions comment injected");
  assert.ok(withTpl.includes("fill every {{placeholder}}"), "fill instruction present");
  ok("draftNotePrompt injects template content as structure guidance");

  const withoutTpl = draftNotePrompt({
    description: "Write a note",
    folders: ["Projects"],
    existingNotes: [],
    today: "2026-08-08",
  });
  assert.ok(!withoutTpl.includes("STRUCTURE TEMPLATE"), "no template section when absent");
  ok("draftNotePrompt without template is unchanged");

  // Missing template name -> getTemplate error surfaces from addNote.
  await assert.rejects(
    engine.addNote("something", { template: "does-not-exist" }),
    /No such template/
  );
  ok("addNote with unknown template rejects");
}

// --- addNote passes the template through to the adapter -------------------
{
  engine.createTemplate("meeting", [
    "---",
    "title: Meeting notes",
    "tags: [meetings]",
    "---",
    "# {{title}}",
    "",
    "<!-- ai-instructions -->",
    "Keep it short.",
    "",
  ].join("\n"));

  lastPrompt = null;
  const item = await engine.addNote("Weekly sync", { template: "meeting" });
  assert.ok(item && item.id, "draft queued");
  assert.ok(lastPrompt, "adapter was called");
  assert.ok(lastPrompt.includes("STRUCTURE TEMPLATE"), "template injected into draft prompt");
  assert.ok(lastPrompt.includes("Keep it short."), "ai-instructions content reached the adapter");
  ok("addNote(description, { template }) injects template into the AI prompt");

  // Plain addNote (no template) still works and carries no template block.
  lastPrompt = null;
  await engine.addNote("Plain note");
  assert.ok(lastPrompt && !lastPrompt.includes("STRUCTURE TEMPLATE"), "no template block without template");
  ok("addNote without template unchanged");
}

// --- API contract routes resolve ------------------------------------------
{
  assert.ok(matchRoute("GET", "/api/templates"), "GET /api/templates matches");
  const get = matchRoute("GET", "/api/templates/meeting");
  assert.ok(get && get.params.name === "meeting", "GET /api/templates/:name -> name param");
  const post = matchRoute("POST", "/api/templates/meeting");
  assert.ok(post && post.params.name === "meeting", "POST /api/templates/:name -> name param");
  const del = matchRoute("DELETE", "/api/templates/meeting");
  assert.ok(del && del.params.name === "meeting", "DELETE /api/templates/:name -> name param");
  // The approval route still resolves with its named params (regression guard).
  const appr = matchRoute("POST", "/api/approvals/7/approve");
  assert.ok(appr && appr.params.id === "7" && appr.params.action === "approve", "approval route params intact");
  ok("API contract routes for templates (GET/POST/DELETE) + approval regression");

  // MCP create_note schema carries the optional template param.
  const { createMcpHandler } = await import("../mcp.js");
  const handler = createMcpHandler(engine);
  const call = async (body) => {
    let out = null;
    await handler(
      { [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } },
      { writeHead(code) { this.code = code; }, end(b) { out = b; } },
      null
    );
    return JSON.parse(out);
  };
  const listResp = await call({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
  const tools = listResp.result.tools;
  const createNote = tools.find((t) => t.name === "create_note");
  assert.ok(createNote, "create_note tool present");
  assert.ok(createNote.inputSchema.properties.template, "create_note accepts template param");
  const listTpl = tools.find((t) => t.name === "list_templates");
  assert.ok(listTpl, "list_templates tool present");
  ok("MCP create_note exposes optional template param");

  // list_templates returns names + descriptions (frontmatter title).
  engine.createTemplate("status-report", "---\ntitle: Status report\n---\n# {{title}}\n\n{{updates}}\n");
  const listed = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_templates", arguments: {} } });
  assert.ok(listed.result, `list_templates succeeded: ${JSON.stringify(listed.error)}`);
  const tpls = listed.result.templates ?? listed.result;
  assert.ok(Array.isArray(tpls) && tpls.some((t) => t.name === "status-report" && t.description === "Status report"),
    `list_templates returns [{name, description}]: ${JSON.stringify(tpls)}`);
  ok("MCP list_templates returns template names + descriptions");

  // Unknown template name -> clear MCP error, not a crash.
  const bad = await call({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "create_note", arguments: { description: "x", template: "nope" } } });
  assert.ok(bad.error, "unknown template returns MCP error");
  assert.match(bad.error.message, /No such template/, "error names the missing template");
  ok("MCP create_note with unknown template returns clear error");
}

// --- CLI registration (issue #63) ------------------------------------------
{
  const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const src = fs.readFileSync(cliPath, "utf-8");
  assert.ok(src.includes('.command("templates")'), "templates command group registered");
  assert.ok(src.includes('.command("list")'), "templates list registered");
  assert.ok(src.includes('.command("show")'), "templates show registered");
  assert.ok(src.includes("--template <name>"), "add accepts --template option");
  assert.ok(src.includes('engine.addNote(description, { template: opts.template })'), "add passes template through");
  ok("CLI registers templates list/show + add --template delegating to the Engine");
}

engine.close();
console.log(`\nISSUE #47: templates CRUD + prompt injection — ${pass} checks passed.`);
