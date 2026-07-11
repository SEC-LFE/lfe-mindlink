// util.js — pure module-level helpers shared across the Engine's sub-controllers
// (issue #8 decomposition). These have no Engine state, so they live here once
// instead of being re-declared per controller.
import { fileURLToPath } from "node:url";

export function now() {
  return new Date().toISOString();
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

/** Models sometimes wrap output in ``` fences despite instructions; strip them. */
export function stripFences(text) {
  const t = text.trim();
  const m = t.match(/^```(?:markdown|md|json)?\n([\s\S]*?)\n```$/);
  return m ? m[1] : t;
}

// Re-export so controllers that only need `__dirname`-style resolution can get
// it without re-importing node:url everywhere.
export { fileURLToPath };
