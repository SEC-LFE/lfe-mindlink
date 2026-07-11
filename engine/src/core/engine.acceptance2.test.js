// Issue #14 acceptance test: link-group policy lives in ONE place.
//
// Proves the two call sites that used to re-implement group policy inline now
// route through the shared helpers:
//   - Engine.search visibility  -> groups.js isHiddenGroup (was inline traits.has("hidden"))
//     undefined `allowedTerms` ReferenceError — the underlying crash is tracked
//     in issue #16; this change routes #applyLinkmap through the shared seam.
//
// Run:  node --test src/core/engine.acceptance2.test.js
//   (or: npm --workspace engine run test)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";

// Injected adapter: deterministic, no network. The linkmap/autolink paths are
// deterministic (no AI), but Engine may resolve the adapter lazily, so stub it.
const ADAPTER = {
  generate: async () => ({ content: "---\ntitle: New Note\ntags: [seed]\n---\n" }),
  embed: async () => [0],
};
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue14-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Concepts");
// public.md: public group, mentions the linkmap term.
w("Concepts/public.md", "---\ntitle: Public\ntags: [open]\n---\n# Public\nMentions Zebrafacts in passing.\n");
// secret.md: carries the `hidden` trait (group: secret); also mentions the term
// (so linkmap would try to link public -> secret, and secret -> itself).
w("Concepts/secret.md", "---\ntitle: Secret\ngroup: secret\ntags: [classified]\n---\n# Secret\nAlso mentions Zebrafacts.\n");
// groups.md: `secret` has the hidden trait; rule `secret -> secret` means
// secret may only link within itself, so public -> secret is FORBIDDEN.
w("groups.md", [
  "---", "title: Link Groups", "tags: [groups]", "---", "",
  "# Link Groups", "",
  "## Groups", "- public", "- secret (hidden)", "",
  "## Rules", "- secret -> secret", "",
].join("\n"));
// linkmap.md: would inline-link the term "Zebrafacts" to secret.md everywhere.
w("linkmap.md", [
  "---", "title: Link Map", "tags: [linkmap]", "---", "",
  "# Link Map", "",
  "- Zebrafacts -> [[Concepts/secret.md]]", "",
].join("\n"));

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };
const engine = new Engine(root, { adapter: ADAPTER });

// --- visibility: search routes through groups.js isHiddenGroup -----------
{
  // Default (hidden=true) shows hidden-group notes (current behaviour, preserved).
  const shown = engine.search("Zebrafacts");
  assert.ok(shown.some((r) => r.path === "Concepts/secret.md"), "default search includes the hidden-group note");
  ok("search default (hidden=true) includes hidden-group note via isHiddenGroup");

  // hidden=false suppresses hidden-group notes.
  const suppressed = engine.search("Zebrafacts", { hidden: false });
  assert.ok(!suppressed.some((r) => r.path === "Concepts/secret.md"), "hidden=false suppresses the hidden-group note");
  ok("search hidden=false suppresses hidden-group note via isHiddenGroup");
}

// --- eligibility: linkmap routes through linker.js filterLinkableTerms ----
{
  // sync() runs Indexer.#applyLinkmap, which must use filterLinkableTerms
  // (not the old undefined `allowedTerms`). Before the fix this THREW
  // ReferenceError; the rule secret->secret forbids public->secret, so
  // public.md must NOT receive an inline link to secret.md.
  engine.sync();
  const publicBody = fs.readFileSync(path.join(root, "Concepts/public.md"), "utf-8");
  assert.ok(
    !publicBody.includes("[[Concepts/secret.md"),
    "linkmap did not inline-link public -> secret (eligibility via filterLinkableTerms)"
  );
  ok("linkmap eligibility routes through filterLinkableTerms (public -> secret blocked)");
}

engine.close();
console.log(`\nISSUE #14: group-policy unification — ${pass} checks passed.`);
