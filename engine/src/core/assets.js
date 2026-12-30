// assets.js — the Assets sub-controller (issue #53).
//
// Image/PDF attachments for notes. Files live under <vault>/.mindlink/assets/
// <encoded-note-path>/<filename> (collision-safe), with a row in the `assets`
// table linking each file to its note. .mindlink/ is never walked as notes, so
// attachments never show up in the graph or trigger the watcher.
import fs from "node:fs";
import path from "node:path";
import { now } from "./util.js";

export const MAX_ASSET_BYTES = 10 * 1024 * 1024;

const TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
};
export const ALLOWED_EXTENSIONS = Object.keys(TYPES);

/** Does the file's content look like the type its extension claims? */
function sniffOk(ext, buf) {
  const head = buf.subarray(0, 16);
  switch (ext) {
    case ".png": return head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    case ".jpg":
    case ".jpeg": return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case ".gif": return head.subarray(0, 4).toString("latin1") === "GIF8";
    case ".webp": return head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP";
    case ".pdf": return head.subarray(0, 4).toString("latin1") === "%PDF";
    case ".svg": return /<svg[\s>]/i.test(buf.subarray(0, 2048).toString("utf8"));
    default: return false;
  }
}

export class Assets {
  constructor(ctx) {
    this.ctx = ctx;
  }

  get vaultPath() { return this.ctx.vaultPath; }
  get db() { return this.ctx.db; }
  get root() { return path.join(this.vaultPath, ".mindlink", "assets"); }

  /**
   * Store an uploaded file against an existing note.
   * @returns {{id, filename, rel_path, mime_type, size, url, markdown}}
   */
  saveAsset(notePath, originalName, buf) {
    if (!notePath) throw new Error("note is required");
    let note = this.db.prepare("SELECT id FROM notes WHERE path = ?").get(notePath);
    if (!note) { this.ctx.sync(); note = this.db.prepare("SELECT id FROM notes WHERE path = ?").get(notePath); }
    if (!note) throw new Error(`No such note: ${notePath}`);

    const base = path.basename(String(originalName ?? "")).replace(/[^\w.\- ]+/g, "_").replace(/^\.+/, "") || "file";
    const ext = path.extname(base).toLowerCase();
    if (!TYPES[ext]) throw new Error(`File type not allowed: ${ext || "(none)"} (allowed: ${ALLOWED_EXTENSIONS.join(", ")})`);
    if (!buf?.length) throw new Error("Empty file");
    if (buf.length > MAX_ASSET_BYTES) throw new Error(`File too large (max ${MAX_ASSET_BYTES / 1024 / 1024} MB)`);
    if (!sniffOk(ext, buf)) throw new Error(`File content does not look like a ${ext.slice(1)} file`);

    const slug = encodeURIComponent(notePath.replace(/\.md$/i, ""));
    const dir = path.join(this.root, slug);
    fs.mkdirSync(dir, { recursive: true });
    const stem = base.slice(0, base.length - ext.length);
    let filename = base, n = 1;
    while (fs.existsSync(path.join(dir, filename))) filename = `${stem}-${n++}${ext}`;
    fs.writeFileSync(path.join(dir, filename), buf);

    const rel = `${slug}/${filename}`;
    const id = this.db
      .prepare("INSERT INTO assets (note_id, filename, rel_path, mime_type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(note.id, filename, rel, TYPES[ext], buf.length, now()).lastInsertRowid;
    const url = "/assets/" + rel.split("/").map(encodeURIComponent).join("/");
    const isImage = TYPES[ext].startsWith("image/");
    return {
      id: Number(id), filename, rel_path: rel, mime_type: TYPES[ext], size: buf.length, url,
      markdown: `${isImage ? "!" : ""}[${filename.replace(/[\[\]]/g, "")}](${url})`,
    };
  }

  listAssets(notePath) {
    return this.db
      .prepare(
        `SELECT a.id, a.filename, a.rel_path, a.mime_type, a.size, a.created_at
           FROM assets a JOIN notes n ON n.id = a.note_id WHERE n.path = ? ORDER BY a.id`
      )
      .all(notePath)
      .map((a) => ({ ...a, url: "/assets/" + a.rel_path.split("/").map(encodeURIComponent).join("/") }));
  }

  /** Resolve a decoded rel_path to {abs, mime} — null if unknown or outside the assets dir. */
  resolveAsset(relPath) {
    const root = path.resolve(this.root);
    const abs = path.resolve(root, relPath);
    if (!abs.startsWith(root + path.sep)) return null;
    const ext = path.extname(abs).toLowerCase();
    if (!TYPES[ext] || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    return { abs, mime: TYPES[ext] };
  }
}
