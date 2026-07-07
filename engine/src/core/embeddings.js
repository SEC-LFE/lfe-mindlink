// Semantic embeddings for the Phase 2 linker upgrade (plan Section 5, Phase 2:
// "Refine the linker using embeddings or semantic similarity instead of
// keyword overlap"). Runs fully local/offline via transformers.js so it works
// regardless of which AI provider (claude/ollama/mock) is configured — the
// linker's link quality shouldn't depend on having an API key set.
//
// First call downloads the model (~90MB, Xenova/all-MiniLM-L6-v2) to the
// transformers.js cache dir; every call after that is fully offline.
//
// transformers.js (and its onnxruntime/sharp native addons) cannot live inside
// the pkg snapshot, so the packaged sidecar keeps it external (see
// scripts/package-engine.mjs) and loads it from real disk: a node_modules dir
// next to the executable, or wherever MINDLINK_TRANSFORMERS_DIR points — the
// same pattern db/index.js uses for better_sqlite3.node. If the module isn't
// there, embeddings are simply unavailable: embed() returns null and the
// linker falls back to its tag/keyword scoring.
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

let pipelinePromise = null;
let warned = false;

async function loadTransformers() {
  const dir =
    process.env.MINDLINK_TRANSFORMERS_DIR ??
    process.env.VAULTMIND_TRANSFORMERS_DIR ??
    (process.pkg ? path.join(path.dirname(process.execPath), "node_modules") : null);
  // The bare specifier is split so pkg's static scanner can't follow it: this
  // branch never runs inside the packaged binary (process.pkg forces `dir`),
  // and snapshotting transformers + onnx binaries would add ~70MB for nothing.
  if (!dir) return import(["@xenova", "transformers"].join("/"));
  const entry = path.join(dir, "@xenova/transformers", "src", "transformers.js");
  try {
    return await import(pathToFileURL(entry).href);
  } catch {
    // pkg's runtime has no dynamic-import callback, so import() always throws
    // there — but Node ≥22.12 can require() ESM, and pkg's patched require
    // passes absolute real-disk paths through to the filesystem.
    return createRequire(import.meta.url)(entry);
  }
}

function getPipeline() {
  if (!pipelinePromise) {
    pipelinePromise = loadTransformers()
      .then(({ pipeline, env }) => {
        // Personal-tool default: don't probe the local filesystem for models
        // that aren't there, just use the (cached-after-first-run) hosted copy.
        env.allowLocalModels = false;
        return pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
      })
      .catch((err) => {
        if (!warned) {
          warned = true;
          console.warn(`embeddings unavailable (${err.message}) — linker falls back to tag/keyword scoring`);
        }
        return null; // cached: don't retry the import on every call
      });
  }
  return pipelinePromise;
}

/**
 * Embed a piece of text into a fixed-length vector (mean-pooled, normalized).
 * Returns null when the embeddings stack isn't available in this build.
 * @param {string} text
 * @returns {Promise<Float32Array|null>}
 */
export async function embed(text) {
  const extractor = await getPipeline();
  if (!extractor) return null;
  const truncated = String(text).slice(0, 8000); // keep inputs sane-sized
  const output = await extractor(truncated, { pooling: "mean", normalize: true });
  return Float32Array.from(output.data);
}

/** Cosine similarity between two equal-length vectors, in [-1, 1]. */
export function cosineSimilarity(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // both vectors are already normalized by the pipeline above
}

/** Pack a Float32Array for SQLite BLOB storage. */
export function packVector(vector) {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

/** Unpack a SQLite BLOB back into a Float32Array. */
export function unpackVector(buffer) {
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4);
}
