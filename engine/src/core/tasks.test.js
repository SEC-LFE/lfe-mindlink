// Issue #49 acceptance test: Tasks sub-controller (checkbox scanning) +
// Engine facade + CLI wiring.
//
// Coverage:
//   - scanTasks walks active notes, parses - [ ] / - [x], returns
//     [{ notePath, lineNumber, text, checked, metadata }]
//   - metadata extraction: due:YYYY-MM-DD, !priority, @context tokens
//   - toggleTask reads file, toggles checkbox, writes back immediately
//   - archived notes excluded by default; --all includes them
//   - CLI commands registered (mindlink tasks list / tasks toggle)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { fileURLToPath } from "node:url";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-tasks-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);

mkdir("Projects");
mkdir("Archive");
mkdir("Index");
w("Projects/todo.md", [
  "# Todo",
  "",
  "- [ ] Finish the report due:2026-08-15 !!! @work",
  "- [x] Ship the release @ops",
  "- [ ] Call the vendor @home due:2026-08-20",
  "Some non-task text",
  "- [ ] ",
].join("\n"));
w("Projects/quiet.md", "# No tasks here\nJust prose.\n");
mkdir("Archive");
w("Archive/old.md", "- [ ] Archived task @done\n");
w("Index/index.md", "# Index\n");
w("groups.md", "default: public\n");

const ADAPTER = {
  generate: async () => ({ content: "---\ntitle: X\n---\n# X\n" }),
  embed: async () => [0],
};

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };
const engine = new Engine(root, { adapter: ADAPTER });
engine.sync();
// Archive folder is not auto-excluded: lifecycle status drives it.
// Set AFTER sync — sync() is files-win and would reactivate the note.
engine.setNoteStatus("Archive/old.md", "archived");

// --- scanTasks: extraction + metadata -------------------------------------
{
  const tasks = engine.scanTasks();
  // Archived note excluded by default; active note has 3 tasks + 1
  // empty-text checkbox line.
  assert.ok(Array.isArray(tasks), "scanTasks returns an array");
  assert.equal(tasks.length, 4, "3 tasks + 1 empty-text task in active note");

  const first = tasks.find((t) => t.notePath === "Projects/todo.md" && t.lineNumber === 3);
  assert.ok(first, "first task found at line 3");
  assert.equal(first.checked, false, "unchecked task");
  assert.equal(first.text, "Finish the report", "due/priority/context tokens stripped from text");
  assert.equal(first.metadata.due, "2026-08-15", "due:YYYY-MM-DD extracted");
  assert.equal(first.metadata.priority, 3, "!!! priority = 3");
  assert.deepEqual(first.metadata.contexts, ["work"], "@context extracted");

  const done = tasks.find((t) => t.lineNumber === 4);
  assert.equal(done.checked, true, "checked task");
  assert.equal(done.text, "Ship the release", "text cleaned");
  assert.deepEqual(done.metadata.contexts, ["ops"], "second context");

  const vendor = tasks.find((t) => t.lineNumber === 5);
  assert.equal(vendor.metadata.due, "2026-08-20", "second due date");
  assert.deepEqual(vendor.metadata.contexts, ["home"], "second context");
  ok("scanTasks parses checkboxes, due dates, priorities, contexts");

  const all = engine.scanTasks({ all: true });
  assert.ok(all.some((t) => t.notePath === "Archive/old.md"), "--all includes archived notes");
  ok("scanTasks({ all }) includes archived notes");

  const none = engine.scanTasks({ all: false });
  assert.ok(!none.some((t) => t.notePath === "Archive/old.md"), "archived excluded by default");
  ok("archived notes excluded by default");
}

// --- toggleTask: file rewrite ---------------------------------------------
{
  const before = fs.readFileSync(path.join(root, "Projects/todo.md"), "utf-8");
  const r = engine.toggleTask("Projects/todo.md", 3);
  assert.equal(r.changed, true, "toggle reports changed");
  assert.equal(r.checked, true, "unchecked -> checked");
  const after = fs.readFileSync(path.join(root, "Projects/todo.md"), "utf-8");
  assert.ok(after.includes("- [x] Finish the report due:2026-08-15 !!! @work"), "file rewritten with [x]");
  assert.notEqual(after, before, "file content changed");

  // Toggle back
  const r2 = engine.toggleTask("Projects/todo.md", 3);
  assert.equal(r2.checked, false, "checked -> unchecked");
  const after2 = fs.readFileSync(path.join(root, "Projects/todo.md"), "utf-8");
  assert.ok(after2.includes("- [ ] Finish the report due:2026-08-15 !!! @work"), "toggled back to [ ]");
  ok("toggleTask rewrites the checkbox line in place");

  assert.throws(() => engine.toggleTask("Projects/quiet.md", 1), /not a task/);
  assert.throws(() => engine.toggleTask("Projects/todo.md", 999), /out of range/);
  assert.throws(() => engine.toggleTask("nope.md", 1), /ENOENT/);
  ok("toggleTask rejects non-task lines, out-of-range lines, missing files");
}

// --- CLI registration ------------------------------------------------------
{
  const cliPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.js");
  const src = fs.readFileSync(cliPath, "utf-8");
  assert.ok(src.includes('.command("tasks")'), "tasks command group registered");
  assert.ok(src.includes('.command("list")'), "tasks list registered");
  assert.ok(src.includes('.command("toggle")'), "tasks toggle registered");
  assert.ok(src.includes("engine.scanTasks"), "list delegates to engine.scanTasks");
  assert.ok(src.includes("engine.toggleTask"), "toggle delegates to engine.toggleTask");
  ok("CLI registers tasks list + toggle delegating to the Engine facade");
}

engine.close();
console.log(`\nISSUE #49: task scan engine + CLI — ${pass} checks passed.`);
