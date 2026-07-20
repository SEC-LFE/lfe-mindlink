// noteMutation.test.js — ADR 001: the shared "mutate an existing note" envelope.
//
// Exercises absInsideVault (strict escape semantics) and mutateExisting (guard
// + mutator + conditional post-sync) through a fake ctx, no full Engine needed.
// Run: node --test src/core/noteMutation.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { absInsideVault, mutateExisting } from "./noteMutation.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-noteMutation-"));
const vaultPath = root;
const w = (rel, body) => {
  const abs = path.join(vaultPath, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
};

// Fake ctx: tracks sync() + emitted events, exposes vaultPath + a no-op sync.
const makeCtx = () => {
  let syncs = 0;
  const events = [];
  return {
    vaultPath,
    sync() { syncs += 1; },
    syncCount: () => syncs,
    emit(event, payload) { events.push({ event, payload }); },
    events,
    eventCount: (name) => events.filter((e) => e.event === name).length,
  };
};

test("absInsideVault: rejects the vault root itself", () => {
  assert.equal(absInsideVault(vaultPath, ""), false);
});

test("absInsideVault: accepts a nested note path", () => {
  assert.equal(absInsideVault(vaultPath, "Concepts/a.md"), true);
});

test("absInsideVault: rejects a path traversal escape", () => {
  assert.equal(absInsideVault(vaultPath, "../escape.md"), false);
  assert.equal(absInsideVault(vaultPath, "Concepts/../../escape.md"), false);
});

test("absInsideVault: rejects an absolute path outside the vault", () => {
  assert.equal(absInsideVault(vaultPath, "/etc/passwd"), false);
});

test("mutateExisting: throws Path escapes the vault on traversal", () => {
  const ctx = makeCtx();
  assert.throws(
    () => mutateExisting(ctx, "../escape.md", () => ({ changed: true })),
    /Path escapes the vault/
  );
  assert.equal(ctx.syncCount(), 0, "no sync on guard failure");
});

test("mutateExisting: throws No such note for a missing file", () => {
  const ctx = makeCtx();
  assert.throws(
    () => mutateExisting(ctx, "Concepts/missing.md", () => ({ changed: true })),
    /No such note in vault/
  );
  assert.equal(ctx.syncCount(), 0, "no sync on guard failure");
});

test("mutateExisting: runs mutator + syncs on a valid existing note", () => {
  w("Notes/a.md", "# A\nbody\n");
  const ctx = makeCtx();
  let seenAbs = null;
  const result = mutateExisting(ctx, "Notes/a.md", ({ abs }) => {
    seenAbs = abs;
    fs.appendFileSync(abs, "\nappended\n");
    return { path: "Notes/a.md", changed: true };
  });
  assert.equal(seenAbs, path.join(vaultPath, "Notes/a.md"));
  assert.equal(ctx.syncCount(), 1, "synced exactly once after mutation");
  assert.deepEqual(result, { path: "Notes/a.md", changed: true });
  assert.ok(fs.readFileSync(path.join(vaultPath, "Notes/a.md"), "utf-8").includes("appended"));
});

test("mutateExisting: skips sync when mutator returns changed:false", () => {
  w("Notes/b.md", "# B\n");
  const ctx = makeCtx();
  const result = mutateExisting(ctx, "Notes/b.md", () => ({ changed: false }));
  assert.equal(ctx.syncCount(), 0, "no sync when unchanged");
  assert.deepEqual(result, { changed: false });
});

test("mutateExisting: propagates a mutator throw without syncing", () => {
  w("Notes/c.md", "# C\n");
  const ctx = makeCtx();
  assert.throws(
    () => mutateExisting(ctx, "Notes/c.md", () => { throw new Error("boom"); }),
    /boom/
  );
  assert.equal(ctx.syncCount(), 0, "no sync after a thrown mutation");
});

test("mutateExisting: emits note-changed with the path on a real change", () => {
  w("Notes/d.md", "# D\n");
  const ctx = makeCtx();
  mutateExisting(ctx, "Notes/d.md", () => ({ changed: true }));
  assert.equal(ctx.eventCount("note-changed"), 1, "one note-changed event");
  assert.deepEqual(ctx.events[0].payload, { path: "Notes/d.md" });
});

test("mutateExisting: does NOT emit note-changed when unchanged", () => {
  w("Notes/e.md", "# E\n");
  const ctx = makeCtx();
  mutateExisting(ctx, "Notes/e.md", () => ({ changed: false }));
  assert.equal(ctx.eventCount("note-changed"), 0, "no event when unchanged");
});
