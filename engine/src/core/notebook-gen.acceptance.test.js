// Notebook generation acceptance test.
//
// Run:  node --test src/core/notebook-gen.acceptance.test.js
//   (or: npm --workspace engine run test)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";

const payload = JSON.stringify({
  topic: "Cybersecurity",
  folder: "Concepts",
  notes: [
    {
      title: "Security Fundamentals",
      tags: ["security", "fundamentals"],
      content_md: "# Security Fundamentals\n\nBasics of [[Risk Management]] and [[Security Fundamentals]].",
    },
    {
      title: "Risk Management",
      tags: ["risk"],
      content_md: "# Risk Management\n\nSee also [[Security Fundamentals]].",
    },
  ],
});

const ADAPTER = {
  async generate(prompt) {
    const p = String(prompt);
    if (p.includes("generating a small connected notebook")) {
      return { content: `\`\`\`notebook\n${payload}\n\`\`\`` };
    }
    if (p.includes("You route requests for LFE Mindlink")) {
      return { content: '{"action":"add","notebook":"cybersecurity"}' };
    }
    return { content: "```notebook\n{}\n```" };
  },
  embed: async () => [0],
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-notebook-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Index");
mkdir("Concepts");
w("Index/index.md", "# Index\n");
w("groups.md", "[]\n");

const engine = new Engine(root, { adapter: ADAPTER });
engine.sync();

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };

// --- createNotebook queues multiple notes ------------------------------------
{
  const result = await engine.createNotebook("Cybersecurity");
  ok("createNotebook returns notebook envelope");
  assert.ok(result && typeof result === "object", "notebook result is object");
  assert.ok(Array.isArray(result.notes), "notes is array");
  assert.ok(result.notes.length >= 1, "queued at least one note");

  const paths = result.notes.map((n) => String(n.path));
  ok("created notebook-local note paths");
  assert.ok(paths.every((p) => String(p).startsWith("Concepts/cybersecurity/")), "notebook folder");

  const bodies = result.notes.map((n) => String(n.content));
  ok("queued notes carry content");
  assert.ok(
    bodies.some((b) => b.includes("risk-management")),
    "includes notebook content"
  );

  const approvals = engine.listApprovals("pending");
  ok("approval queue contains notebook notes");
  assert.equal(approvals.length, result.notes.length);
}

// --- createNotebook rewrites notebook-local wikilinks to planned paths --------
{
  const result = await engine.createNotebook("React");
  ok("react notebook queues notes");
  assert.ok(result.notes.length >= 1, "queued at least one note");

  const linkTargets = result.notes.flatMap((note) => {
    const matches = String(note.content || "").match(/\[\[([^\[\]]+)\]\]/g) || [];
    return matches.map((m) => m.replace(/[\[\]]/g, ""));
  });
  ok("notebook-local wrapped links are normal paths");
  assert.ok(
    linkTargets.some((target) => target.includes("/")),
    "notebook-local link rewritten to path form"
  );
}

// --- chat router maps notebook intent to createNotebook ----------------------
{
  const r = await engine.chat("make a notebook on cybersecurity");
  ok("chat routes notebook intent");
  assert.equal(r.type, "notebook");
  assert.ok(Array.isArray(r.notebook.notes), "chat returns notebook envelope");
}

engine.close();
console.log(`\nNotebook generation: ${pass} checks passed.`);
