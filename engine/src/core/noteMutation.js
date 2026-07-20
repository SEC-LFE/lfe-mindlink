// noteMutation.js — the shared "mutate an EXISTING note" envelope (ADR 001).
//
// Every method that edits an existing vault note used to re-implement the
// same three-step contract inline: assert the resolved path stays inside the
// vault, assert the file exists, perform the mutation, then ctx.sync(). That
// scattered guard was duplicated across NoteEdit, Groups, and Reset — and the
// AI paths (editNote, autolinkNote) even omitted the escape guard entirely.
//
// This module owns that envelope behind one function. The mutator receives the
// resolved absolute path and performs the actual write; the envelope owns the
// guard and the post-mutation re-index. Callers that need reconcile-on-read
// (the AI paths) call ctx.sync() themselves *before* mutateExisting — the
// envelope owns only the post-mutation sync.
import fs from "node:fs";
import path from "node:path";

/**
 * True iff `relPath` resolves to a location strictly inside `vaultPath`.
 * Uses the strict formulation (rejects the vault root itself and is
 * path-separator safe), shared by every caller via this one function.
 */
export function absInsideVault(vaultPath, relPath) {
  const abs = path.resolve(vaultPath, relPath);
  return abs !== vaultPath && abs.startsWith(vaultPath + path.sep);
}

/**
 * Guard + mutate + re-index an EXISTING note behind one envelope.
 *
 * @param {object} ctx - the engine facade (needs vaultPath + sync()).
 * @param {string} relPath - vault-relative note path (existing file only).
 * @param {(h:{abs:string,relPath:string,vaultPath:string}) => object} mutator
 *   performs the actual write; its return value is passed through. If it has
 *   `changed === false` the post-mutation sync is skipped.
 * @param {{requireNonEmpty?: boolean}} [opts]
 * @returns the mutator's return value.
 */
export function mutateExisting(ctx, relPath, mutator, { requireNonEmpty = false } = {}) {
  const abs = path.join(ctx.vaultPath, relPath);
  if (!absInsideVault(ctx.vaultPath, relPath)) {
    throw new Error(`Path escapes the vault: ${relPath}`);
  }
  if (!fs.existsSync(abs)) {
    throw new Error(`No such note in vault: ${relPath}`);
  }
  const result = mutator({ abs, relPath, vaultPath: ctx.vaultPath });
  if (!result || result.changed !== false) {
    ctx.sync(); // pick the mutation up into the index
    // Q1 (research memo): announce the mutation so listeners (future live UI
    // push, undo stack, reactive indexer) can react instead of polling. Only
    // fired when something actually changed.
    ctx.emit("note-changed", { path: relPath });
  }
  return result;
}
