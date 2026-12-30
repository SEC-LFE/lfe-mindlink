import { test } from "node:test";
import assert from "node:assert/strict";
import * as G from "./groupsModel.js";

const base = () => ({
  groups: { public: [], private: ["ai-restricted"], hidden: ["hidden", "ai-restricted"], work: [] },
  folderDefaults: [{ folder: "Journal", group: "private" }, { folder: "Work", group: "work" }],
  rules: { work: ["work", "public"], private: ["private", "work"] },
});

test("cloneConfig is deep: editing the copy never touches the server payload", () => {
  const src = base();
  const c = G.cloneConfig(src);
  c.groups.work.push("hidden");
  c.folderDefaults[0].folder = "x";
  c.rules.work.push("*");
  assert.deepEqual(src, base());
});

test("model functions never mutate their input", () => {
  const cfg = base();
  const frozen = JSON.stringify(cfg);
  G.setPrivate(cfg, "work", true);
  G.setHidden(cfg, "work", true);
  G.addGroup(cfg, "x");
  G.removeGroup(cfg, "work");
  G.addFolderDefault(cfg);
  G.setFolderDefault(cfg, 0, { folder: "z" });
  G.removeFolderDefault(cfg, 0);
  G.toggleRuleTarget(cfg, "work", "*");
  G.addRule(cfg, "hidden");
  G.removeRule(cfg, "work");
  assert.equal(JSON.stringify(cfg), frozen);
});

test("hidden implies private: turning hidden on adds both traits", () => {
  const c = G.setHidden(base(), "work", true);
  assert.deepEqual([...c.groups.work].sort(), ["ai-restricted", "hidden"]);
});

test("turning hidden off keeps private", () => {
  let c = G.setHidden(base(), "work", true);
  c = G.setHidden(c, "work", false);
  assert.deepEqual(c.groups.work, ["ai-restricted"]);
});

test("private can be toggled on and off independently", () => {
  let c = G.setPrivate(base(), "work", true);
  assert.deepEqual(c.groups.work, ["ai-restricted"]);
  c = G.setPrivate(c, "work", false);
  assert.deepEqual(c.groups.work, []);
});

test("groupClass: hidden wins over private", () => {
  assert.equal(G.groupClass([]), "");
  assert.equal(G.groupClass(["ai-restricted"]), "gp-private");
  assert.equal(G.groupClass(["hidden", "ai-restricted"]), "gp-hidden");
});

test("new group names: trimmed, lower-cased, validated", () => {
  const cfg = base();
  assert.deepEqual(G.checkNewGroupName(cfg, "  Clients "), { ok: true, name: "clients" });
  assert.equal(G.checkNewGroupName(cfg, "   ").reason, "empty");
  assert.equal(G.checkNewGroupName(cfg, "WORK").reason, "duplicate");
  assert.equal(G.checkNewGroupName(cfg, "has space").reason, "invalid");
  assert.equal(G.checkNewGroupName(cfg, "-lead").reason, "invalid");
  assert.equal(G.checkNewGroupName(cfg, "a_b-9").ok, true);
});

test("names that exist on Object.prototype are real new names, not duplicates", () => {
  const cfg = base();
  assert.equal(G.checkNewGroupName(cfg, "constructor").ok, true);
  const c = G.addGroup(cfg, "__proto__");
  assert.ok(Object.prototype.hasOwnProperty.call(c.groups, "__proto__"));
  assert.equal(Object.getPrototypeOf(c.groups), Object.prototype);
});

test("removeGroup cascades: its rule, it as a rule target, its folder defaults", () => {
  const c = G.removeGroup(base(), "work");
  assert.ok(!("work" in c.groups));
  assert.ok(!("work" in c.rules));
  assert.deepEqual(c.rules.private, ["private"]);
  assert.deepEqual(c.folderDefaults, [{ folder: "Journal", group: "private" }]);
});

test("removeGroup leaves unrelated groups, rules and defaults alone", () => {
  const c = G.removeGroup(base(), "work");
  assert.deepEqual(c.groups.private, ["ai-restricted"]);
  assert.deepEqual(c.groups.hidden, ["hidden", "ai-restricted"]);
});

test("folder defaults: add points at the first group, edit and remove by index", () => {
  let c = G.addFolderDefault(base());
  assert.deepEqual(c.folderDefaults.at(-1), { folder: "", group: "public" });
  c = G.setFolderDefault(c, 2, { folder: "A/B" });
  c = G.setFolderDefault(c, 2, { group: "work" });
  assert.deepEqual(c.folderDefaults[2], { folder: "A/B", group: "work" });
  c = G.removeFolderDefault(c, 0);
  assert.deepEqual(c.folderDefaults.map((d) => d.folder), ["Work", "A/B"]);
  assert.deepEqual(G.addFolderDefault({ groups: {}, folderDefaults: [], rules: {} }).folderDefaults, [{ folder: "", group: "public" }]);
});

test("folderCandidates: every ancestor folder once, sorted", () => {
  const notes = [{ path: "B/x/n1.md" }, { path: "A/n2.md" }, { path: "B/x/n3.md" }, { path: "top.md" }];
  assert.deepEqual(G.folderCandidates(notes), ["A", "B", "B/x"]);
  assert.deepEqual(G.folderCandidates(undefined), []);
});

test("rule targets toggle on and off, '*' included", () => {
  let c = G.toggleRuleTarget(base(), "work", "*");
  assert.deepEqual(c.rules.work, ["work", "public", "*"]);
  c = G.toggleRuleTarget(c, "work", "public");
  assert.deepEqual(c.rules.work, ["work", "*"]);
});

test("a new rule defaults to itself + public; rulelessGroups shrinks and grows with it", () => {
  const cfg = base();
  assert.deepEqual(G.rulelessGroups(cfg), ["public", "hidden"]);
  const c = G.addRule(cfg, "hidden");
  assert.deepEqual(c.rules.hidden, ["hidden", "public"]);
  assert.deepEqual(G.rulelessGroups(c), ["public"]);
  assert.deepEqual(G.rulelessGroups(G.removeRule(c, "hidden")), ["public", "hidden"]);
});
