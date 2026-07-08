// Packages the Node engine as a single executable for Tauri's sidecar
// mechanism (plan Section 9.1).
//
// Tool choice, as of mid-2026: the original vercel/pkg is archived, and Node's
// built-in single-executable-application support is still experimental and
// awkward with native addons. @yao-pkg/pkg (the maintained pkg fork) is the
// more stable option, so that's what this uses. Two files ship next to the
// executable because they can't live inside it: better_sqlite3.node (native
// addon) and schema.sql (fallback copy; normally read from the pkg snapshot).
//
// Usage: node scripts/package-engine.mjs [--target host|win|linux]
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const engineDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(engineDir, "..");
const outDir = path.join(repoRoot, "src-tauri", "binaries");

const targetArg = process.argv.includes("--target")
  ? process.argv[process.argv.indexOf("--target") + 1]
  : "host";

// Map to pkg targets and the Rust target-triple suffix Tauri expects on
// sidecar binaries (tauri.conf.json bundle.externalBin).
//
// The pkg Node major MUST match the Node that built better_sqlite3.node (that
// native addon ships next to the executable and is loaded via dlopen at
// runtime). npm install builds/downloads the addon for the *host* Node, so the
// pkg runtime is pinned to the host's Node major here — hardcoding it (e.g.
// node22 while the host runs node24) yields an ERR_DLOPEN_FAILED
// NODE_MODULE_VERSION mismatch that crashes the engine on first DB open.
const nodeMajor = process.versions.node.split(".")[0];
const nodeTag = `node${nodeMajor}`;
const PLATFORMS = {
  "linux-x64": { pkg: `${nodeTag}-linux-x64`, triple: "x86_64-unknown-linux-gnu", ext: "" },
  "win32-x64": { pkg: `${nodeTag}-win-x64`, triple: "x86_64-pc-windows-msvc", ext: ".exe" },
  "darwin-x64": { pkg: `${nodeTag}-macos-x64`, triple: "x86_64-apple-darwin", ext: "" },
  "darwin-arm64": { pkg: `${nodeTag}-macos-arm64`, triple: "aarch64-apple-darwin", ext: "" },
};
const hostKey = `${process.platform}-${process.arch}`;
const key = targetArg === "win" ? "win32-x64" : targetArg === "linux" ? "linux-x64" : hostKey;
const platform = PLATFORMS[key];
if (!platform) throw new Error(`Unsupported platform: ${key}`);

const run = (cmd) => execSync(cmd, { cwd: engineDir, stdio: "inherit" });

// 1. Bundle the ESM engine into one CJS file (pkg needs CJS input).
//    import.meta.url is shimmed via banner+define so db/index.js keeps working.
//    @xenova/transformers stays external: it drags in onnxruntime/sharp native
//    .node addons that esbuild can't bundle and pkg can't snapshot. The engine
//    loads it lazily from real disk at runtime (embeddings.js) — ship a
//    node_modules dir with @xenova/transformers + its deps next to the
//    executable (or set MINDLINK_TRANSFORMERS_DIR); without it the engine
//    still runs, minus semantic scoring in the linker.
fs.mkdirSync(path.join(engineDir, "dist"), { recursive: true });
run(
  [
    "npx esbuild src/sidecar.js --bundle --platform=node --format=cjs",
    "--outfile=dist/engine.cjs",
    "--external:@xenova/transformers",
    `--banner:js="const importMetaUrl = require('node:url').pathToFileURL(__filename).href;"`,
    "--define:import.meta.url=importMetaUrl",
    "--log-level=warning",
  ].join(" ")
);

// 2. Single executable via pkg.
fs.mkdirSync(outDir, { recursive: true });
const exe = path.join(outDir, `mindlink-engine-${platform.triple}${platform.ext}`);
run(`npx pkg dist/engine.cjs --target ${platform.pkg} --output "${exe}"`);

// 3. Ship the native addon + schema fallback next to the executable.
const nativeAddon = path.join(repoRoot, "node_modules", "better-sqlite3", "build", "Release", "better_sqlite3.node");
if (key === hostKey) {
  fs.copyFileSync(nativeAddon, path.join(outDir, "better_sqlite3.node"));
} else {
  console.warn(
    `NOTE: cross-packaging for ${key} — you must supply a ${key} build of better_sqlite3.node ` +
      `(from better-sqlite3's prebuilt releases) as src-tauri/binaries/better_sqlite3.node`
  );
}
fs.copyFileSync(path.join(engineDir, "db", "schema.sql"), path.join(outDir, "schema.sql"));

console.log(`\nPackaged sidecar: ${exe}`);
