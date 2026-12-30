import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "./engineModel.js";

test("each provider shows only its own inputs and note", () => {
  assert.deepEqual(E.providerForm("ollama").fields, ["ollamaHost", "ollamaModel"]);
  assert.deepEqual(E.providerForm("claude").fields, ["claudeModel"]);
  assert.deepEqual(E.providerForm("mock").fields, []);
  assert.match(E.providerForm("ollama").note, /running Ollama/);
  assert.match(E.providerForm("claude").note, /ANTHROPIC_API_KEY/);
  assert.match(E.providerForm("mock").note, /offline stub/);
  assert.deepEqual(E.PROVIDERS, ["claude", "ollama", "mock"]);
});

test("the patch carries the provider plus only its visible fields", () => {
  const all = { ollamaHost: "h", ollamaModel: "m", claudeModel: "c" };
  assert.deepEqual(E.providerPatch("ollama", all), { provider: "ollama", ollamaHost: "h", ollamaModel: "m" });
  assert.deepEqual(E.providerPatch("claude", all), { provider: "claude", claudeModel: "c" });
  assert.deepEqual(E.providerPatch("mock", all), { provider: "mock" });
});

test("a field with no input on screen is left out, an empty string is kept", () => {
  assert.deepEqual(E.providerPatch("ollama", { ollamaHost: "h" }), { provider: "ollama", ollamaHost: "h" });
  assert.deepEqual(E.providerPatch("claude", { claudeModel: "" }), { provider: "claude", claudeModel: "" });
});

test("messages: provider, watcher, sync", () => {
  assert.match(E.providerSavedMessage("ollama"), /^AI provider set to ollama /);
  assert.equal(E.watcherMessage(true), "Filesystem watcher enabled.");
  assert.equal(E.watcherMessage(false), "Filesystem watcher disabled.");
  assert.equal(E.syncLabel({ notes: 7, links: 9 }), "synced: 7 notes, 9 links");
});

test("folder-index message counts each bucket and mentions errors only when there are some", () => {
  const base = { queued: [1, 2], updated: [1], skipped: [] };
  const clean = E.folderIndexMessage({ ...base, errors: [] });
  assert.match(clean, /2 new index\(es\) queued/);
  assert.match(clean, /1 refreshed in place/);
  assert.match(clean, /0 hand-written one\(s\) left alone\./);
  assert.ok(!clean.includes("error(s)"));
  assert.match(E.folderIndexMessage({ ...base, errors: [1] }), /left alone, 1 error\(s\)\./);
});

test("embeddings message: unavailable build vs counts", () => {
  assert.match(E.embedMessage({ unavailable: true }), /unavailable on this build/);
  assert.equal(E.embedMessage({ updated: 3, total: 10 }), "Embeddings up to date: 3 of 10 note(s) (re)computed.");
});

test("wipe wording stays loud about being permanent", () => {
  assert.match(E.WIPE_CONFIRM, /ALL notes/);
  assert.match(E.WIPE_CONFIRM, /cannot be undone/);
  assert.match(E.wipeMessage({ removed: [1, 2, 3] }), /removed 3 file\(s\)/);
  assert.equal(E.indexLine({ notes: 5, links: 8 }), "5 notes · 8 links");
});
