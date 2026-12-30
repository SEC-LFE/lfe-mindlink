// Issue #66: HTTP routes behind the interface's Tasks panel.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-tasks-api-"));
fs.mkdirSync(path.join(root, "P"));
fs.writeFileSync(path.join(root, "P/a.md"), "# A\n\n- [ ] one due:2020-01-01\n- [x] two\n");
fs.writeFileSync(path.join(path.dirname(root), "outside-secret.md"), "- [ ] nope\n");

const server = await startServer(root, { port: 0, host: "127.0.0.1", noWatch: true });
const base = `http://127.0.0.1:${server.address().port}`;
const post = (p, body) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("GET /api/tasks lists tasks with metadata", async () => {
  const { tasks } = await (await fetch(base + "/api/tasks")).json();
  assert.equal(tasks.length, 2);
  const one = tasks.find((t) => t.text === "one");
  assert.equal(one.checked, false);
  assert.equal(one.metadata.due, "2020-01-01");
  assert.equal(one.lineNumber, 3);
});

test("POST /api/tasks/toggle flips the checkbox on disk", async () => {
  const r = await post("/api/tasks/toggle", { path: "P/a.md", line: 3 });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).checked, true);
  assert.match(fs.readFileSync(path.join(root, "P/a.md"), "utf8"), /- \[x\] one/);
});

test("toggle rejects bad input, non-task lines and paths outside the vault", async () => {
  assert.equal((await post("/api/tasks/toggle", { path: "P/a.md" })).status, 400);
  assert.equal((await post("/api/tasks/toggle", { path: "P/a.md", line: 1 })).status, 400);
  assert.equal((await post("/api/tasks/toggle", { path: "../outside-secret.md", line: 1 })).status, 400);
  assert.match(fs.readFileSync(path.join(path.dirname(root), "outside-secret.md"), "utf8"), /- \[ \] nope/);
});



test("toggling a task pushes a note-changed event over SSE (Tasks panel live update)", async () => {
  const ac = new AbortController();
  const res = await fetch(base + "/api/events", { signal: ac.signal });
  const reader = res.body.getReader();
  const got = new Promise(async (resolve) => {
    let buf = "";
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return resolve(null);
      buf += dec.decode(value);
      if (/event: note-changed[\s\S]*P\/a\.md/.test(buf)) return resolve(buf);
    }
  });
  await new Promise((r) => setTimeout(r, 150));
  await post("/api/tasks/toggle", { path: "P/a.md", line: 4 });
  const evt = await Promise.race([got, new Promise((r) => setTimeout(() => r(null), 3000))]);
  ac.abort();
  assert.ok(evt, "note-changed SSE event received");
});

test("toggle goes through the NoteMutation envelope: snapshots a version and re-indexes (ADR 001)", async () => {
  fs.writeFileSync(path.join(root, "P/b.md"), "# B\n\n- [ ] undo me\n");
  await fetch(base + "/api/tasks"); // let the index pick the note up
  const before = (await (await fetch(base + "/api/note/versions?path=P/b.md")).json()).versions.length;
  const r = await post("/api/tasks/toggle", { path: "P/b.md", line: 3 });
  assert.equal(r.status, 200);
  const { versions } = await (await fetch(base + "/api/note/versions?path=P/b.md")).json();
  assert.equal(versions.length, before + 1, "a version snapshot was taken");
  const v = await (await fetch(base + `/api/note/versions/${versions[0].id}`)).json();
  assert.match(JSON.stringify(v), /- \[ \] undo me/, "snapshot holds the pre-toggle content");
  const { tasks } = await (await fetch(base + "/api/tasks?all=1")).json();
  assert.equal(tasks.find((t) => t.text === "undo me").checked, true, "task list reflects the toggle");
});

test.after(() => server.close());
