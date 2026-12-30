import { build } from "esbuild";
import fs from "node:fs";
fs.mkdirSync("dist", { recursive: true });
await build({
  entryPoints: ["entry.js"], bundle: true, minify: true, format: "iife",
  globalName: "MindlinkCM", target: "es2020", outfile: "dist/mindlink-cm.js", legalComments: "linked",
});
console.log("built dist/mindlink-cm.js", fs.statSync("dist/mindlink-cm.js").size, "bytes");
