import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Opens (and initializes if needed) the LFE Mindlink SQLite index.
 * @param {string} dbPath - absolute path to the .sqlite file, typically inside the vault's own config folder.
 * @returns {import("better-sqlite3").Database}
 */
export function openDb(dbPath) {
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });

  const db = new Database(dbPath, { nativeBinding: nativeBindingOverride() });
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(loadSchema());
  migrate(db);

  return db;
}

/**
 * CREATE TABLE IF NOT EXISTS in schema.sql only covers brand-new databases —
 * a vault indexed before the Phase 2 embeddings columns existed needs them
 * added in place. SQLite's ALTER TABLE has no "ADD COLUMN IF NOT EXISTS", so
 * check first.
 */
function migrate(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(notes)").all().map((c) => c.name));
  if (!columns.has("embedding")) db.exec("ALTER TABLE notes ADD COLUMN embedding BLOB");
  if (!columns.has("content_hash")) db.exec("ALTER TABLE notes ADD COLUMN content_hash TEXT");
  // Link groups ("grp" — GROUP is an SQL keyword). Resolved at sync time.
  if (!columns.has("grp")) db.exec("ALTER TABLE notes ADD COLUMN grp TEXT NOT NULL DEFAULT 'public'");
  // Issue #18 / #24: incremental reconcile + fingerprint-aware embeddings.
  // fingerprint = "mtimeMs:size" of the .md file; embedded_hash = file hash
  // last fed to the embedding model (so ensureEmbeddings skips unchanged notes
  // without re-reading/re-hashing the whole vault). Additive cache columns —
  // the notes/links/tags contracts are untouched.
  if (!columns.has("fingerprint")) db.exec("ALTER TABLE notes ADD COLUMN fingerprint TEXT");
  if (!columns.has("embedded_hash")) db.exec("ALTER TABLE notes ADD COLUMN embedded_hash TEXT");
  if (!columns.has("pinned")) db.exec("ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
  if (!columns.has("color")) db.exec("ALTER TABLE notes ADD COLUMN color TEXT");
  // FTS5 full-text index (cache over notes' rendered text). Created guarded:
  // some better-sqlite3 builds lack the porter tokenizer or FTS5 entirely; if
  // so, search() falls back to a file scan and the vault still opens.
  try {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
         note_id UNINDEXED, title, path, tags, body,
         tokenize = 'unicode61'
       )`
    );
  } catch {}
}

/**
 * In the packaged single-executable, better-sqlite3's .node addon cannot live
 * inside the binary — it ships alongside it (or wherever the Tauri shell says
 * via MINDLINK_SQLITE_NATIVE; legacy VAULTMIND_SQLITE_NATIVE still honored).
 * In dev this returns undefined and
 * better-sqlite3 resolves its addon normally.
 */
function nativeBindingOverride() {
  const fromEnv = process.env.MINDLINK_SQLITE_NATIVE ?? process.env.VAULTMIND_SQLITE_NATIVE;
  if (fromEnv) return fromEnv;
  if (process.pkg) return path.join(path.dirname(process.execPath), "better_sqlite3.node");
  return undefined;
}

/**
 * The schema lives next to this file in dev, but the packaged single-executable
 * (esbuild bundle -> pkg, see scripts/package-engine.mjs) relocates __dirname,
 * so also look relative to the bundle and the executable itself.
 */
function loadSchema() {
  const candidates = [
    path.join(__dirname, "schema.sql"),
    path.join(__dirname, "../db/schema.sql"),
    path.join(path.dirname(process.execPath), "schema.sql"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf-8");
  }
  throw new Error(`schema.sql not found (looked in: ${candidates.join(", ")})`);
}
