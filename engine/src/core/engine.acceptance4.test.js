// Issue #16 acceptance test: a rule-bearing linkmap.md no longer crashes
// sync(), and the links it applies honour group rules (eligible links are
// applied, forbidden ones are not). The ReferenceError half of #16 was fixed
// in #14 (Indexer.#applyLinkmap routes through filterLinkableTerms); the
// dead-facade-helpers half was deleted in #15/#16's cleanup. This test pins
// the remaining acceptance criterion: sync() with a rule-bearing linkmap
// applies links without error AND respects group directionality.
//
// Run:  node --test src/core/engine.acceptance4.test.js
//   (or: npm --workspace engine run test)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";

const ADAPTER = { generate: async () => ({ content: "---\ntitle: New Note\ntags: [seed]\n---\n" }), embed: async () => [0] };

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-issue16-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Concepts");
// alpha (public): mentions both linkmap terms.
w("Concepts/alpha.md", "---\ntitle: Alpha\ntags: [open]\n---\n# Alpha\nMentions Beta and also Zebrafacts.\n");
// beta (public): the allowed linkmap target.
w("Concepts/beta.md", "---\ntitle: Beta\ntags: [open]\n---\n# Beta\n");
// secret (hidden trait): the forbidden linkmap target.
w("Concepts/secret.md", "---\ntitle: Secret\ngroup: secret\ntags: [classified]\n---\n# Secret\n");
// groups.md: secret has the hidden trait; rule "secret -> secret" means
// public -> secret is FORBIDDEN, public -> public is allowed.
w("groups.md", [
  "---", "title: Link Groups", "tags: [groups]", "---", "",
  "# Link Groups", "",
  "## Groups", "- public", "- secret (hidden)", "",
  "## Rules", "- secret -> secret", "",
].join("\n"));
// linkmap.md: two rules — one eligible (public->public), one forbidden (public->secret).
w("linkmap.md", [
  "---", "title: Link Map", "tags: [linkmap]", "---", "",
  "# Link Map", "",
  "- Beta -> [[Concepts/beta.md]]", "",
  "- Zebrafacts -> [[Concepts/secret.md]]", "",
].join("\n"));

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };

const engine = new Engine(root, { adapter: ADAPTER });

// sync() must not throw on a rule-bearing linkmap.md (the old allowedTerms
// ReferenceError would surface here).
engine.sync();
ok("sync() with a rule-bearing linkmap.md does not throw");

const alphaBody = fs.readFileSync(path.join(root, "Concepts/alpha.md"), "utf-8");

// Eligible link (public -> public) IS applied. The linkmap renders as a
// wikilink; the path form is "Concepts/beta" (no .md) with a display alias.
assert.ok(alphaBody.includes("[[Concepts/beta") && alphaBody.includes("Beta"),
  "eligible linkmap link (public -> public) was applied");
ok("linkmap applies eligible links (public -> public)");

// Forbidden link (public -> secret) is NOT applied.
assert.ok(!alphaBody.includes("[[Concepts/secret.md"),
  "forbidden linkmap link (public -> secret) was blocked by group rules");
ok("linkmap respects group rules (public -> secret blocked)");

engine.close();
console.log(`\n# ISSUE #16: linkmap ReferenceError + dead facade helpers — ${pass} checks passed.`);
