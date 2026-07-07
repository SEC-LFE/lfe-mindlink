// Entry point for the packaged sidecar binary Tauri spawns (plan Section 9.1).
// Kept separate from server.js so the esbuild bundle has a plain entry with no
// "am I main?" detection.
import fs from "node:fs";
import path from "node:path";
import { startServer } from "./server.js";

try {
  process.loadEnvFile(path.join(process.cwd(), ".env"));
} catch {}

const vaultPath = process.argv[2] ?? process.env.MINDLINK_VAULT ?? process.env.VAULTMIND_VAULT ?? "./vault";
const port = Number(process.env.MINDLINK_PORT ?? process.env.VAULTMIND_PORT ?? 7440);

// First run of the desktop app: create the vault folder rather than dying.
// (The CLI stays strict so a mistyped path never silently creates a vault.)
fs.mkdirSync(path.resolve(vaultPath), { recursive: true });

startServer(vaultPath, { port }).catch((err) => {
  console.error(`mindlink-engine failed to start: ${err.message}`);
  process.exit(1);
});

// Tauri kills the sidecar on window close; exit cleanly on signals too.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => process.exit(0));
}
