// Local HTTP bridge between the static interface and the engine.
// Deliberately simple (plan Section 8 / build notes): plain node:http JSON API
// on localhost, single user, no auth — this is a personal tool, not a hardened
// API. Every route delegates to the same Engine the CLI uses.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Engine } from "./core/engine.js";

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
    // The Tauri webview loads from its own origin (e.g. tauri://localhost),
    // so the bridge must allow cross-origin calls. Bound to 127.0.0.1 only.
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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

export function startServer(vaultPath, { port = 7440, host = "127.0.0.1" } = {}) {
  let engine = new Engine(vaultPath);
  engine.sync();

  // One ingest batch at a time, run in the background so the UI can poll
  // progress instead of staring at a blocked request (real AI providers take
  // seconds per file — a 50-file import is minutes).
  let ingestJob = null;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const route = `${req.method} ${url.pathname}`;

    try {
      if (req.method === "OPTIONS") return json(res, 204, {});

      if (route === "GET /api/health") {
        return json(res, 200, {
          ok: true,
          vault: engine.vaultPath,
          provider: engine.getSettings().provider,
          port,
          home: os.homedir(), // default "device root" suggestion for the UI
        });
      }
      if (route === "GET /api/events") {
        // Issue #18 / #27: push instead of poll. The interface opens an
        // EventSource here; we forward the engine's in-process
        // `note-changed` / `approvals` EventEmitter (the seam Q1 /
        // ADR 001 already emitted) so an idle vault triggers zero reconcile
        // work — the client only refreshes on a real event.
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write("retry: 3000\n\n");
        const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        const onNote = (p) => send("note-changed", p);
        const onApprovals = (p) => send("approvals", p ?? {});
        engine.on("note-changed", onNote);
        engine.on("approvals", onApprovals);
        const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
        req.on("close", () => {
          clearInterval(heartbeat);
          engine.off("note-changed", onNote);
          engine.off("approvals", onApprovals);
        });
        return; // keep the response open
      }
      if (route === "GET /api/settings") {
        return json(res, 200, { ...engine.getSettings(), vault: engine.vaultPath });
      }
      if (route === "POST /api/settings") {
        const patch = await readBody(req);
        return json(res, 200, engine.updateSettings(patch));
      }
      if (route === "POST /api/vault") {
        // Switch which vault this engine serves, live. The new path must be
        // an existing directory — same strictness as the CLI; creating a
        // brand-new vault is a deliberate act (start.sh / `init`), not a
        // side effect of a typo in the settings panel.
        const { path: newVault } = await readBody(req);
        if (!newVault) return json(res, 400, { error: "path is required" });
        const next = new Engine(newVault); // throws if not a directory
        next.sync();
        engine.close();
        engine = next;
        return json(res, 200, { ok: true, vault: engine.vaultPath, provider: engine.getSettings().provider });
      }
      if (route === "GET /api/graph") {
        return json(res, 200, engine.getGraph());
      }
      if (route === "POST /api/folders/hidden") {
        const { hiddenFolders } = await readBody(req);
        return json(res, 200, { hiddenFolders: engine.setHiddenFolders(hiddenFolders) });
      }
      if (route === "POST /api/folders/revealed") {
        const { revealedFolders } = await readBody(req);
        return json(res, 200, { revealedFolders: engine.setRevealedFolders(revealedFolders) });
      }
      if (route === "GET /api/folders/hidden-candidates") {
        return json(res, 200, { candidates: engine.listHiddenCandidates() });
      }
      if (route === "GET /api/approvals") {
        return json(res, 200, engine.listApprovals());
      }
      if (route === "GET /api/search") {
        const hidden = url.searchParams.get("hidden") !== "0";
        return json(res, 200, engine.search(url.searchParams.get("q") ?? "", { hidden }));
      }
      if (route === "GET /api/note") {
        const relPath = url.searchParams.get("path") ?? "";
        const abs = path.join(engine.vaultPath, relPath);
        if (!abs.startsWith(engine.vaultPath) || !fs.existsSync(abs)) {
          return json(res, 404, { error: `No such note: ${relPath}` });
        }
        return json(res, 200, { path: relPath, content: fs.readFileSync(abs, "utf-8") });
      }
      if (route === "POST /api/sync") {
        return json(res, 200, engine.sync());
      }
      if (route === "POST /api/embed") {
        return json(res, 200, await engine.ensureEmbeddings());
      }
      if (route === "POST /api/index-folders") {
        return json(res, 200, engine.generateFolderIndexes());
      }
      if (route === "GET /api/reset/candidates") {
        return json(res, 200, engine.listResetCandidates());
      }
      if (route === "POST /api/reset") {
        const { paths } = await readBody(req);
        if (!Array.isArray(paths)) return json(res, 400, { error: "paths (array) is required" });
        try {
          return json(res, 200, engine.resetGenerated(paths));
        } catch (err) {
          return json(res, 400, { error: err.message });
        }
      }
      if (route === "POST /api/wipe") {
        const { paths } = await readBody(req);
        if (!Array.isArray(paths) || !paths.length) {
          return json(res, 400, { error: "paths (non-empty array) is required" });
        }
        try {
          return json(res, 200, engine.wipeNotes(paths));
        } catch (err) {
          return json(res, 400, { error: err.message });
        }
      }
      if (route === "POST /api/wipe-all") {
        // Destructive: deletes every .md note + generated artifacts + the
        // index cache, leaving .mindlink config + groups.md so the engine
        // stays functional. The client must confirm before calling.
        try {
          return json(res, 200, engine.wipeEntireVault());
        } catch (err) {
          return json(res, 500, { error: err.message });
        }
      }
      if (route === "POST /api/chat") {
        const { message } = await readBody(req);
        if (!message) return json(res, 400, { error: "message is required" });
        return json(res, 200, await engine.chat(message));
      }
      if (route === "POST /api/add") {
        const { description } = await readBody(req);
        if (!description) return json(res, 400, { error: "description is required" });
        return json(res, 200, await engine.addNote(description));
      }
      if (route === "POST /api/ingest") {
        const { path: sourcePath } = await readBody(req);
        if (!sourcePath) return json(res, 400, { error: "path is required" });
        if (ingestJob && !ingestJob.finished) {
          return json(res, 409, { error: `An ingest batch is already running (${ingestJob.done}/${ingestJob.total})` });
        }
        ingestJob = { source: sourcePath, total: 0, done: 0, current: null, finished: false, result: null, error: null };
        const job = ingestJob;
        engine
          .ingestPath(sourcePath, {
            onProgress: ({ file, index, total }) => {
              job.total = total; job.done = index; job.current = file;
            },
          })
          .then((result) => { job.result = result; })
          .catch((err) => { job.error = err.message; })
          .finally(() => { job.finished = true; job.current = null; });
        return json(res, 200, { started: true, source: sourcePath });
      }
      if (route === "GET /api/ingest/status") {
        return json(res, 200, ingestJob ?? { idle: true });
      }
      if (route === "POST /api/approvals/batch") {
        const { ids, action } = await readBody(req);
        if (!Array.isArray(ids) || !ids.length) return json(res, 400, { error: "ids (non-empty array) is required" });
        if (action !== "approve" && action !== "discard") return json(res, 400, { error: "action must be 'approve' or 'discard'" });
        const result = action === "approve" ? engine.approveMany(ids) : engine.discardMany(ids);
        return json(res, 200, result);
      }
      if (route === "POST /api/edit") {
        const { path: notePath, instruction, allowPrivate } = await readBody(req);
        if (!notePath || !instruction) return json(res, 400, { error: "path and instruction are required" });
        try {
          return json(res, 200, await engine.editNote(notePath, instruction, { allowPrivate: !!allowPrivate }));
        } catch (err) {
          if (err.code !== "AI_CONSENT_REQUIRED") throw err;
          // 403 with a machine-readable code so the interface can ask the
          // user and retry with allowPrivate: true.
          return json(res, 403, { error: err.message, code: err.code, path: notePath, group: err.group });
        }
      }
      if (route === "GET /api/groups") {
        return json(res, 200, { ...engine.getGroups(), violations: engine.linkViolations() });
      }
      if (route === "POST /api/groups") {
        const { content } = await readBody(req);
        if (typeof content !== "string") return json(res, 400, { error: "content (string) is required" });
        return json(res, 200, { ...engine.saveGroups(content), violations: engine.linkViolations() });
      }
      if (route === "POST /api/groups/config") {
        // Structured save from the visual groups editor — serialized to the
        // same groups.md the raw editor writes (the file stays authoritative).
        const structured = await readBody(req);
        return json(res, 200, { ...engine.saveGroupsConfig(structured), violations: engine.linkViolations() });
      }
      if (route === "POST /api/folder/group") {
        const { folder, group, clearOverrides } = await readBody(req);
        if (!folder) return json(res, 400, { error: "folder is required" });
        return json(res, 200, engine.setFolderGroup(folder, group ?? "", { clearOverrides: !!clearOverrides }));
      }
      if (route === "POST /api/note/group") {
        const { path: notePath, group } = await readBody(req);
        if (!notePath) return json(res, 400, { error: "path is required" });
        return json(res, 200, engine.setGroup(notePath, group ?? ""));
      }
      if (route === "POST /api/note/save") {
        const { path: notePath, content } = await readBody(req);
        if (!notePath || content === undefined) return json(res, 400, { error: "path and content are required" });
        return json(res, 200, engine.saveNote(notePath, content));
      }
      if (route === "POST /api/tags") {
        const { path: notePath, tags } = await readBody(req);
        if (!notePath || !Array.isArray(tags)) return json(res, 400, { error: "path and tags (array) are required" });
        return json(res, 200, engine.setTags(notePath, tags));
      }
      if (route === "POST /api/link") {
        const { source, target } = await readBody(req);
        if (!source || !target) return json(res, 400, { error: "source and target are required" });
        return json(res, 200, engine.linkNotes(source, target));
      }
      if (route === "POST /api/autolink") {
        const { path: notePath } = await readBody(req);
        if (!notePath) return json(res, 400, { error: "path is required" });
        return json(res, 200, engine.autolinkNote(notePath));
      }
      const approvalAction = url.pathname.match(/^\/api\/approvals\/(\d+)\/(approve|discard|update)$/);
      if (req.method === "POST" && approvalAction) {
        const id = Number(approvalAction[1]);
        if (approvalAction[2] === "update") {
          const { content } = await readBody(req);
          if (!content) return json(res, 400, { error: "content is required" });
          return json(res, 200, engine.updateApproval(id, content));
        }
        const result = approvalAction[2] === "approve" ? engine.approve(id) : engine.discard(id);
        return json(res, 200, result);
      }

      // Static interface files, so the UI can be developed in a plain browser
      // tab before any Tauri packaging (plan Section 5, Phase 2).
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
      // Defensive: an SSE response has already sent its 200 headers and
      // cannot receive an error frame — just drop the error in that case.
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
