// Local HTTP bridge between the static interface and the engine.
// Deliberately simple (plan Section 8 / build notes): plain node:http JSON API
// on localhost, single user, no auth — this is a personal tool, not a hardened
// API. Every route delegates to the same Engine the CLI uses.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseMultipart } from "./core/multipart.js";
import { MAX_ASSET_BYTES } from "./core/assets.js";
import { fileURLToPath } from "node:url";
import { Engine } from "./core/engine.js";
import { matchRoute } from "./api-contract.js";
import { createMcpHandler } from "./mcp.js";
import { checkRequest, corsHeaders } from "./core/originGuard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INTERFACE_DIR = path.resolve(__dirname, "../../interface");

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
};

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json",
    // CORS headers are set per request by the origin guard (originGuard.js):
    // echoed only for an allowed Origin, never "*".
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

export function startServer(vaultPath, { port = 7440, host = "127.0.0.1", noWatch = false } = {}) {
  let engine = new Engine(vaultPath);
  engine.sync();

  // Issue #36: start the watcher by default (serve is an interactive session).
  // --no-watch or settings.watcher=false disables it.
  if (!noWatch && engine.getSettings().watcher !== false) {
    engine.startWatcher();
  }

  // One ingest batch at a time, run in the background so the UI can poll
  // progress instead of staring at a blocked request (real AI providers take
  // seconds per file — a 50-file import is minutes).
  let ingestJob = null;
  const mcpHandler = createMcpHandler(engine);

  const server = http.createServer(async (req, res) => {
    // Trust boundary: runs before anything else (see originGuard.js).
    const guard = checkRequest(req);
    if (!guard.ok) {
      res.writeHead(guard.status, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: guard.error }));
    }
    for (const [k, v] of Object.entries(corsHeaders(guard.corsOrigin))) res.setHeader(k, v);
    const url = new URL(req.url, `http://${req.headers.host}`);
    const route = `${req.method} ${url.pathname}`;
    // Route handlers keyed by API_ROUTES key.
    // Each is (req, res, url, params) => response | undefined.
    // Returning undefined means the handler already sent the response (SSE).
    const H = {
      HEALTH() {
        return json(res, 200, { ok: true, vault: engine.vaultPath,
          provider: engine.getSettings().provider, port, home: os.homedir() });
      },
      EVENTS() {
        res.writeHead(200, { "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" });
        res.write("retry: 3000\n\n");
        const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        const onNote = (p) => send("note-changed", p);
        const onApprovals = (p) => send("approvals", p ?? {});
        engine.on("note-changed", onNote);
        engine.on("approvals", onApprovals);
        const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
        req.on("close", () => { clearInterval(heartbeat);
          engine.off("note-changed", onNote); engine.off("approvals", onApprovals); });
      },
      SETTINGS_GET() {
        return json(res, 200, { ...engine.getSettings(), vault: engine.vaultPath });
      },
      async SETTINGS_POST() {
        const patch = await readBody(req);
        return json(res, 200, engine.updateSettings(patch));
      },
      async VAULT() {
        const { path: newVault } = await readBody(req);
        if (!newVault) return json(res, 400, { error: "path is required" });
        const next = new Engine(newVault);
        next.sync(); engine.close(); engine = next;
        return json(res, 200, { ok: true, vault: engine.vaultPath, provider: engine.getSettings().provider });
      },
      GRAPH() { return json(res, 200, engine.getGraph()); },
      UNLINKED() {
        try { engine.sync(); return json(res, 200, { items: engine.unlinkedMentions() }); }
        catch (err) { return json(res, 500, { error: err.message }); }
      },
      async FOLDERS_HIDDEN() {
        const { hiddenFolders } = await readBody(req);
        return json(res, 200, { hiddenFolders: engine.setHiddenFolders(hiddenFolders) });
      },
      async FOLDERS_REVEALED() {
        const { revealedFolders } = await readBody(req);
        return json(res, 200, { revealedFolders: engine.setRevealedFolders(revealedFolders) });
      },
      FOLDERS_HIDDEN_CAND() {
        return json(res, 200, { candidates: engine.listHiddenCandidates() });
      },
      APPROVALS() { return json(res, 200, engine.listApprovals()); },
      SEARCH() {
        const hidden = url.searchParams.get("hidden") !== "0";
        return json(res, 200, engine.search(url.searchParams.get("q") ?? "", { hidden }));
      },
      NOTE() {
        const relPath = url.searchParams.get("path") ?? "";
        const abs = path.join(engine.vaultPath, relPath);
        if (!abs.startsWith(engine.vaultPath) || !fs.existsSync(abs))
          return json(res, 404, { error: `No such note: ${relPath}` });
        return json(res, 200, { path: relPath, content: fs.readFileSync(abs, "utf-8") });
      },
      SYNC() { return json(res, 200, engine.sync()); },
      async EMBED() { return json(res, 200, await engine.ensureEmbeddings()); },
      INDEX_FOLDERS() { return json(res, 200, engine.generateFolderIndexes()); },
      RESET_CANDIDATES() { return json(res, 200, engine.listResetCandidates()); },
      async RESET() {
        const { paths } = await readBody(req);
        if (!Array.isArray(paths)) return json(res, 400, { error: "paths (array) is required" });
        try { return json(res, 200, engine.resetGenerated(paths)); }
        catch (err) { return json(res, 400, { error: err.message }); }
      },
      async WIPE() {
        const { paths } = await readBody(req);
        if (!Array.isArray(paths) || !paths.length)
          return json(res, 400, { error: "paths (non-empty array) is required" });
        try { return json(res, 200, engine.wipeNotes(paths)); }
        catch (err) { return json(res, 400, { error: err.message }); }
      },
      WIPE_ALL() {
        try { return json(res, 200, engine.wipeEntireVault()); }
        catch (err) { return json(res, 500, { error: err.message }); }
      },
      async CHAT() {
        const { message } = await readBody(req);
        if (!message) return json(res, 400, { error: "message is required" });
        return json(res, 200, await engine.chat(message));
      },
      async ADD() {
        const { description } = await readBody(req);
        if (!description) return json(res, 400, { error: "description is required" });
        return json(res, 200, await engine.addNote(description));
      },
      async NOTEBOOK() {
        const { topic } = await readBody(req);
        if (!topic || !String(topic).trim()) return json(res, 400, { error: "topic is required" });
        try { return json(res, 200, await engine.createNotebook(String(topic).trim())); }
        catch (err) { return json(res, 400, { error: err.message }); }
      },
      async INGEST() {
        const { path: sourcePath } = await readBody(req);
        if (!sourcePath) return json(res, 400, { error: "path is required" });
        if (ingestJob && !ingestJob.finished)
          return json(res, 409, { error: `An ingest batch is already running (${ingestJob.done}/${ingestJob.total})` });
        ingestJob = { source: sourcePath, total: 0, done: 0, current: null, finished: false, result: null, error: null };
        const job = ingestJob;
        engine.ingestPath(sourcePath, { onProgress: ({ file, index, total }) => {
          job.total = total; job.done = index; job.current = file;
        }}).then((r) => { job.result = r; }).catch((e) => { job.error = e.message; })
          .finally(() => { job.finished = true; job.current = null; });
        return json(res, 200, { started: true, source: sourcePath });
      },
      INGEST_STATUS() { return json(res, 200, ingestJob ?? { idle: true }); },
      async APPROVALS_BATCH() {
        const { ids, action } = await readBody(req);
        if (!Array.isArray(ids) || !ids.length) return json(res, 400, { error: "ids (non-empty array) is required" });
        if (action !== "approve" && action !== "discard") return json(res, 400, { error: "action must be 'approve' or 'discard'" });
        return json(res, 200, action === "approve" ? engine.approveMany(ids) : engine.discardMany(ids));
      },
      async APPROVAL_ACTION(matched) {
        const id = Number(matched.params.id);
        if (matched.params.action === "update") {
          const { content } = await readBody(req);
          if (!content) return json(res, 400, { error: "content is required" });
          return json(res, 200, engine.updateApproval(id, content));
        }
        return json(res, 200, matched.params.action === "approve" ? engine.approve(id) : engine.discard(id));
      },
      async EDIT() {
        const { path: notePath, instruction, allowPrivate } = await readBody(req);
        if (!notePath || !instruction) return json(res, 400, { error: "path and instruction are required" });
        try { return json(res, 200, await engine.editNote(notePath, instruction, { allowPrivate: !!allowPrivate })); }
        catch (err) {
          if (err.code !== "AI_CONSENT_REQUIRED") throw err;
          return json(res, 403, { error: err.message, code: err.code, path: notePath, group: err.group });
        }
      },
      GROUPS_GET() { return json(res, 200, { ...engine.getGroups(), violations: engine.linkViolations() }); },
      async GROUPS_POST() {
        const { content } = await readBody(req);
        if (typeof content !== "string") return json(res, 400, { error: "content (string) is required" });
        return json(res, 200, { ...engine.saveGroups(content), violations: engine.linkViolations() });
      },
      async GROUPS_CONFIG() {
        const structured = await readBody(req);
        return json(res, 200, { ...engine.saveGroupsConfig(structured), violations: engine.linkViolations() });
      },
      async FOLDER_GROUP() {
        const { folder, group, clearOverrides } = await readBody(req);
        if (!folder) return json(res, 400, { error: "folder is required" });
        return json(res, 200, engine.setFolderGroup(folder, group ?? "", { clearOverrides: !!clearOverrides }));
      },
      async NOTE_GROUP() {
        const { path: notePath, group } = await readBody(req);
        if (!notePath) return json(res, 400, { error: "path is required" });
        return json(res, 200, engine.setGroup(notePath, group ?? ""));
      },
      async NOTE_STATUS() {
        const { path: notePath, status } = await readBody(req);
        if (!notePath || !status) return json(res, 400, { error: "path and status are required" });
        try { return json(res, 200, engine.setNoteStatus(notePath, status)); }
        catch (err) { return json(res, 400, { error: err.message }); }
      },
      async NOTE_PIN() {
        const { path: notePath, pinned } = await readBody(req);
        if (!notePath || pinned === undefined) return json(res, 400, { error: "path and pinned (boolean) are required" });
        return json(res, 200, engine.pinNote(notePath, pinned));
      },
      async NOTE_SAVE() {
        const { path: notePath, content } = await readBody(req);
        if (!notePath || content === undefined) return json(res, 400, { error: "path and content are required" });
        return json(res, 200, engine.saveNote(notePath, content));
      },
      async NOTE_COLOR() {
        const { path: notePath, color } = await readBody(req);
        if (!notePath || color === undefined) return json(res, 400, { error: "path and color are required (null to clear)" });
        try { return json(res, 200, engine.setNoteColor(notePath, color)); }
        catch (err) { return json(res, 400, { error: err.message }); }
      },
      async LINK() {
        const { source, target } = await readBody(req);
        if (!source || !target) return json(res, 400, { error: "source and target are required" });
        return json(res, 200, engine.linkNotes(source, target));
      },
      async AUTOLINK() {
        const { path: notePath } = await readBody(req);
        if (!notePath) return json(res, 400, { error: "path is required" });
        return json(res, 200, engine.autolinkNote(notePath));
      },
      async UPLOAD() {
        const ct = req.headers["content-type"] ?? "";
        if (!/^multipart\/form-data/i.test(ct)) return json(res, 400, { error: "Expected multipart/form-data" });
        const limit = MAX_ASSET_BYTES + 64 * 1024;
        const chunks = []; let size = 0, tooBig = false;
        await new Promise((resolve, reject) => {
          req.on("data", (c) => { size += c.length; if (size > limit) tooBig = true; else chunks.push(c); });
          req.on("end", resolve); req.on("error", reject);
        });
        if (tooBig) return json(res, 413, { error: `File too large (max ${MAX_ASSET_BYTES / 1024 / 1024} MB)` });
        let parts;
        try { parts = parseMultipart(Buffer.concat(chunks), ct); } catch (err) { return json(res, 400, { error: err.message }); }
        const note = parts.find((p) => p.name === "note")?.data.toString("utf8").trim();
        const file = parts.find((p) => p.name === "file" && p.filename !== null);
        if (!note || !file) return json(res, 400, { error: "note and file fields are required" });
        try { return json(res, 200, engine.saveAsset(note, file.filename, file.data)); }
        catch (err) { return json(res, 400, { error: err.message }); }
      },
      NOTE_ASSETS() {
        const relPath = url.searchParams.get("path") ?? "";
        if (!relPath) return json(res, 400, { error: "path is required" });
        return json(res, 200, { assets: engine.listAssets(relPath) });
      },
      ASSET_GET(matched) {
        let rel;
        try { rel = decodeURIComponent(matched.params.rel); } catch { return json(res, 400, { error: "Bad asset path" }); }
        const a = engine.resolveAsset(rel);
        if (!a) return json(res, 404, { error: "No such asset" });
        res.writeHead(200, {
          "Content-Type": a.mime,
          "Cache-Control": "private, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          // Uploaded SVG/PDF must never run script if opened directly.
          "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
        });
        return res.end(fs.readFileSync(a.abs));
      },
      TASKS() {
        const all = url.searchParams.get("all");
        return json(res, 200, { tasks: engine.scanTasks({ all: all === "1" || all === "true" }) });
      },
      async TASK_TOGGLE() {
        const { path: notePath, line } = await readBody(req);
        if (!notePath || !Number.isInteger(Number(line))) return json(res, 400, { error: "path and integer line are required" });
        try {
          const r = engine.toggleTask(notePath, Number(line));
          return json(res, 200, r);
        } catch (err) { return json(res, 400, { error: err.message }); }
      },
      TRASH() { return json(res, 200, { items: engine.listTrash() }); },
      TEMPLATES() { return json(res, 200, { templates: engine.listTemplates() }); },
      TEMPLATE_GET(matched) {
        try { return json(res, 200, engine.getTemplate(matched.params.name)); }
        catch (err) { return json(res, 404, { error: err.message }); }
      },
      async TEMPLATE_POST(matched) {
        const { content } = await readBody(req);
        if (typeof content !== "string" || !content.trim())
          return json(res, 400, { error: "content is required" });
        try { return json(res, 200, engine.createTemplate(matched.params.name, content)); }
        catch (err) { return json(res, 400, { error: err.message }); }
      },
      TEMPLATE_DELETE(matched) {
        try { return json(res, 200, engine.deleteTemplate(matched.params.name)); }
        catch (err) { return json(res, 404, { error: err.message }); }
      },
      VERSIONS() {
        const relPath = url.searchParams.get("path") ?? "";
        if (!relPath) return json(res, 400, { error: "path is required" });
        return json(res, 200, { versions: engine.getNoteVersions(relPath) });
      },
      VERSION_GET(matched) {
        try { return json(res, 200, engine.getNoteVersion(Number(matched.params.id))); }
        catch (err) { return json(res, 404, { error: err.message }); }
      },
      VERSION_RESTORE(matched) {
        try { return json(res, 200, engine.restoreNoteVersion(Number(matched.params.id))); }
        catch (err) { return json(res, 404, { error: err.message }); }
      },
      MCP() { return mcpHandler(req, res, url); },
    };

    try {
      if (req.method === "OPTIONS") return json(res, 204, {});

      // Match route against contract → dispatch to handler
      const matched = matchRoute(req.method, url.pathname);
      if (matched) {
        const handler = H[matched.key];
        if (handler) {
          const ret = await handler(matched);
          if (ret !== undefined) return ret;
          return; // SSE handler already sent headers
        }
      }

      // Static interface files
      if (req.method === "GET" && fs.existsSync(INTERFACE_DIR)) {
        const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        const abs = path.join(INTERFACE_DIR, rel);
        if (abs.startsWith(INTERFACE_DIR) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          res.writeHead(200, { "Content-Type": MIME[path.extname(abs)] ?? "application/octet-stream" });
          return res.end(fs.readFileSync(abs));
        }
      }
      return json(res, 404, { error: `No route: ${route}` });
    } catch (err) {
      if (!res.headersSent) return json(res, 500, { error: err.message });
    }
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      console.log(`LFE Mindlink engine listening on http://${host}:${port} (vault: ${engine.vaultPath})`);
      resolve(server);
    });
  });
}
