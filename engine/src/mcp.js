// mcp.js — Model Context Protocol (Streamable HTTP) handler.
//
// Crumbs-inspired pattern: shares the Engine facade with the REST API
// instead of duplicating business logic. Lightweight implementation
// without @modelcontextprotocol/sdk — keeps the bundle small and
// avoids a zod dependency for the sidecar pkg build.
//
// Transport: Streamable HTTP (POST /api/mcp, JSON body, JSON response).
// Same localhost-only security model as the REST API — no auth.


import { randomUUID } from "node:crypto";
import { readFileRaw } from "./core/vault/noteIO.js";
function ok(id, result) {
  return { jsonrpc: "2.0", id, result };
}

/** JSON-RPC 2.0 error response */
function err(id, code, message, data) {
  const e = { jsonrpc: "2.0", id, error: { code, message } };
  if (data !== undefined) e.error.data = data;
  return e;
}

// MCP error codes (JSON-RPC reserved range)
const E = {
  PARSE:     -32700,
  INVALID:   -32600,
  NO_METHOD: -32601,
  INTERNAL:  -32603,
  TOOL_ARGS: -32000,
};

/**
 * Build input schema for an MCP tool parameter.
 */
function stringParam(description, required = true) {
  return { type: "string", description, required };
}

/**
 * Create an MCP handler for the given engine.
 * Returns an async (req, res) function that handles MCP requests directly.
 */
export function createMcpHandler(engine) {
  let serverInfo = { name: "lfe-mindlink", version: "0.1.0" };
  let capabilities = { tools: {} };

  /** Tool definitions exposed to MCP clients. */
  const TOOLS = [
    {
      name: "list_notes",
      description: "List all notes in the vault with title, path, tags, and group",
      inputSchema: {
        type: "object",
        properties: {
          folder: { type: "string", description: "Optional folder path to filter by", required: false },
        },
      },
    },
    {
      name: "get_note",
      description: "Get the full content of a note by its vault-relative path",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path like 'AI/rag-pipelines.md'"),
        },
      },
    },
    {
      name: "search_notes",
      description: "Full-text search across all note content",
      inputSchema: {
        type: "object",
        properties: {
          query: stringParam("Search query text"),
        },
      },
    },
    {
      name: "create_note",
      description: "Draft a new note via AI (enters the approval queue — nothing is written until approved)",
      inputSchema: {
        type: "object",
        properties: {
          description: stringParam("What to write about"),
          template: { type: "string", description: "Optional structure template name from .mindlink/templates/ (issue #47)", required: false },
        },
      },
    },
    {
      name: "trash_note",
      description: "Move a note to the trash (soft-delete, restorable)",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path of the note to trash"),
        },
      },
    },
    {
      name: "pin_note",
      description: "Pin or unpin a note (pinned notes sort first in lists and graph)",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path of the note"),
          pinned: { type: "boolean", description: "true to pin, false to unpin" },
        },
        required: ["path", "pinned"],
      },
    },
    {
      name: "set_note_color",
      description: "Set or clear a note's color (CSS color string; null to clear)",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path of the note"),
          color: { type: "string", description: 'CSS color string (e.g. "#FFD23F") or empty string to clear' },
        },
        required: ["path", "color"],
      },
    },
    {
      name: "restore_note",
      description: "Restore a trashed or archived note back to active status",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path of the note to restore"),
        },
      },
    },
    {
      name: "archive_note",
      description: "Archive a note (hidden from graph/search by default, restorable)",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path of the note to archive"),
        },
      },
    },
    {
      name: "unarchive_note",
      description: "Unarchive an archived note back to active status",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path of the note to unarchive"),
        },
      },
    },
    {
      name: "empty_trash",
      description: "Permanently delete all trashed notes from disk (irreversible)",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "edit_note",
      description: "AI-edit an existing note (applies immediately — existing file rule)",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative path of the note to edit"),
          instruction: stringParam("Edit instruction for the AI"),
        },
      },
    },
    {
      name: "get_graph",
      description: "Get the full graph: notes, links, pending approvals, groups, folder tree",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "list_tags",
      description: "List all unique tags across the vault",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "list_templates",
      description: "List available structure templates from .mindlink/templates/ (names + parsed frontmatter descriptions)",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "list_versions",
      description: "List version snapshots of a note (newest first, with timestamps and source)",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative note path"),
        },
      },
    },
    {
      name: "restore_version",
      description: "Restore a note from a version snapshot (current content is snapshotted first, so the restore is reversible)",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "number", description: "Version id from list_versions" },
        },
        required: ["id"],
      },
    },
    {
      name: "scan_all_tasks",
      description: "Scan all notes for markdown checkbox tasks (shape matches scanTasks: notePath, lineNumber, text, checked, metadata)",
      inputSchema: {
        type: "object",
        properties: {
          all: { type: "boolean", description: "Include archived/trashed notes (default: active only)", required: false },
        },
      },
    },
    {
      name: "toggle_task",
      description: "Toggle a checkbox task at a given line in a note (immediate write)",
      inputSchema: {
        type: "object",
        properties: {
          path: stringParam("Vault-relative note path"),
          lineNumber: { type: "number", description: "1-indexed line number of the checkbox" },
        },
        required: ["path", "lineNumber"],
      },
    },
  ];

  /** Dispatch a tool call to the engine. */
  async function callTool(name, args) {
    switch (name) {
      case "list_notes": {
        engine.sync();
        const graph = engine.getGraph();
        let notes = graph.notes;
        if (args?.folder) {
          const prefix = args.folder.endsWith("/") ? args.folder : args.folder + "/";
          notes = notes.filter((n) => n.path === args.folder || n.path.startsWith(prefix));
        }
        return ok(null, notes);
      }
      case "get_note": {
        if (!args?.path) return err(null, E.TOOL_ARGS, "path is required");
        engine.sync();
        try {
          const content = readFileRaw(engine.vaultPath, args.path);
          return ok(null, { path: args.path, content });
        } catch {
          return err(null, E.TOOL_ARGS, `No such note: ${args.path}`);
        }
      }
      case "search_notes": {
        if (!args?.query) return err(null, E.TOOL_ARGS, "query is required");
        return ok(null, engine.search(args.query));
      }
      case "create_note": {
        if (!args?.description) return err(null, E.TOOL_ARGS, "description is required");
        try {
          const result = await engine.addNote(args.description, { template: args.template });
          return ok(null, result);
        } catch (e) {
          // Unknown template names surface as a clear MCP error, not a crash.
          return err(null, E.INTERNAL, e.message);
        }
      }
      case "list_templates": {
        try {
          const templates = engine.listTemplates().map((name) => {
            const t = engine.getTemplate(name);
            return { name, description: t.frontmatter.title ?? name };
          });
          return ok(null, templates);
        } catch (e) {
          return err(null, E.INTERNAL, e.message);
        }
      }
      case "list_versions": {
        if (!args?.path) return err(null, E.TOOL_ARGS, "path is required");
        try {
          return ok(null, engine.getNoteVersions(args.path));
        } catch (e) {
          return err(null, E.INTERNAL, e.message);
        }
      }
      case "restore_version": {
        if (args?.id === undefined) return err(null, E.TOOL_ARGS, "id is required");
        try {
          return ok(null, engine.restoreNoteVersion(Number(args.id)));
        } catch (e) {
          return err(null, E.INTERNAL, e.message);
        }
      }
      case "scan_all_tasks": {
        try {
          return ok(null, engine.scanTasks({ all: args?.all }));
        } catch (e) {
          return err(null, E.INTERNAL, e.message);
        }
      }
      case "toggle_task": {
        if (!args?.path || args?.lineNumber === undefined)
          return err(null, E.TOOL_ARGS, "path and lineNumber are required");
        try {
          return ok(null, engine.toggleTask(args.path, Number(args.lineNumber)));
        } catch (e) {
          return err(null, E.INTERNAL, e.message);
        }
      }
      case "edit_note": {
        if (!args?.path || !args?.instruction)
          return err(null, E.TOOL_ARGS, "path and instruction are required");
        try {
          const result = await engine.editNote(args.path, args.instruction);
          return ok(null, result);
        } catch (e) {
          if (e.code === "AI_CONSENT_REQUIRED")
            return err(null, E.TOOL_ARGS, `AI consent required for note '${args.path}' in group '${e.group}' — set allowPrivate=true`);
          return err(null, E.INTERNAL, e.message);
        }
      }
      case "get_graph": {
        engine.sync();
        return ok(null, engine.getGraph());
      }
      case "list_tags": {
        engine.sync();
        const graph = engine.getGraph();
        const tagSet = new Set();
        for (const n of graph.notes) {
          if (n.tags) n.tags.forEach((t) => tagSet.add(t));
        }
        return ok(null, { tags: [...tagSet].sort() });
      }
      case "trash_note": {
        if (!args?.path) return err(null, E.TOOL_ARGS, "path is required");
        try {
          const r = engine.setNoteStatus(args.path, "trashed");
          return ok(null, r);
        } catch (e) {
          return err(null, E.TOOL_ARGS, e.message);
        }
      }
      case "pin_note": {
        if (!args?.path || args.pinned === undefined) return err(null, E.TOOL_ARGS, "path and pinned are required");
        try {
          const r = engine.pinNote(args.path, args.pinned);
          return ok(null, r);
        } catch (e) {
          return err(null, E.TOOL_ARGS, e.message);
        }
      }
      case "set_note_color": {
        if (!args?.path || args.color === undefined) return err(null, E.TOOL_ARGS, "path and color are required");
        try {
          const r = engine.setNoteColor(args.path, args.color);
          return ok(null, r);
        } catch (e) {
          return err(null, E.TOOL_ARGS, e.message);
        }
      }
      case "restore_note":
      case "unarchive_note": {
        if (!args?.path) return err(null, E.TOOL_ARGS, "path is required");
        try {
          const r = engine.setNoteStatus(args.path, "active");
          return ok(null, r);
        } catch (e) {
          return err(null, E.TOOL_ARGS, e.message);
        }
      }
      case "archive_note": {
        if (!args?.path) return err(null, E.TOOL_ARGS, "path is required");
        try {
          const r = engine.setNoteStatus(args.path, "archived");
          return ok(null, r);
        } catch (e) {
          return err(null, E.TOOL_ARGS, e.message);
        }
      }
      case "empty_trash": {
        try {
          const r = engine.emptyTrash();
          return ok(null, r);
        } catch (e) {
          return err(null, E.INTERNAL, e.message);
        }
      }
      default:
        return err(null, E.NO_METHOD, `Unknown tool: ${name}`);
    }
  }

  /** Process a single JSON-RPC message. */
  async function handleMessage(msg, sessionId) {
    // Validate JSON-RPC 2.0
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      return err(null, E.PARSE, "Invalid JSON-RPC 2.0 message");
    }
    const id = msg.id ?? null;

    // Notification (no id) — one-way, no response
    if (msg.id === undefined || msg.id === null) {
      if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") {
        return null; // Acknowledge silently
      }
      return null;
    }

    switch (msg.method) {
      case "initialize": {
        serverInfo = msg.params?.serverInfo ?? serverInfo;
        capabilities = msg.params?.capabilities ?? capabilities;
        // Issue #59: attach clientInfo to the session.
        const s = sessions.get(sessionId);
        if (s) s.clientInfo = msg.params?.clientInfo ?? null;
        return ok(id, {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "lfe-mindlink", version: "0.1.0" },
        });
      }
      case "tools/list": {
        return ok(id, { tools: TOOLS });
      }
      case "tools/call": {
        const toolName = msg.params?.name;
        if (!toolName) return err(id, E.TOOL_ARGS, "tool name is required");
        const args = msg.params?.arguments ?? {};
        return await callTool(toolName, args);
      }
      default:
        return err(id, E.NO_METHOD, `Unknown method: ${msg.method}`);
    }
  }

  // Issue #59: TTL-based client session tracking. In-memory only — sessions
  // survive the cleanup timer but NOT a process restart. Each request is
  // attributed to a session via the `mcp-session-id` header (auto-generated
  // UUID when absent); initialize captures clientInfo.
  const SESSION_TTL_MS = 30 * 60 * 1000;        // 30 minutes since lastSeen
  const SESSION_CLEANUP_MS = 5 * 60 * 1000;     // eviction pass every 5 min
  const MAX_SESSIONS = 100;
  const sessions = new Map();

  function getOrCreateSession(id, clientInfo) {
    const now = Date.now();
    let session = sessions.get(id);
    if (!session) {
      session = { createdAt: now, lastSeen: now, clientInfo: null };
      sessions.set(id, session);
      console.debug(`[mcp] session created: ${id}`);
    }
    session.lastSeen = now;
    if (clientInfo) session.clientInfo = clientInfo;

    // Cap: past MAX_SESSIONS, evict the least-recently-seen session.
    if (sessions.size > MAX_SESSIONS) {
      let oldestId = null;
      let oldestSeen = Infinity;
      for (const [sid, s] of sessions) {
        if (s.lastSeen < oldestSeen) { oldestSeen = s.lastSeen; oldestId = sid; }
      }
      if (oldestId && oldestId !== id) {
        sessions.delete(oldestId);
        console.debug(`[mcp] session evicted (over ${MAX_SESSIONS}): ${oldestId}`);
      }
    }
    return session;
  }

  /** Evict sessions idle longer than the TTL. */
  function evictStale(now = Date.now()) {
    for (const [sid, s] of sessions) {
      if (now - s.lastSeen > SESSION_TTL_MS) {
        sessions.delete(sid);
        console.debug(`[mcp] session expired (TTL ${SESSION_TTL_MS}ms): ${sid}`);
      }
    }
  }

  // Periodic cleanup — unref'd so it never keeps the process alive.
  const cleanupTimer = setInterval(evictStale, SESSION_CLEANUP_MS);
  cleanupTimer.unref?.();

  /** HTTP handler: processes a POST request with JSON-RPC body. */
  const handler = async function mcpHandler(req, res, _url) {
    // Issue #59: attribute this request to a session (read header, else mint
    // a UUID). initialize clientInfo is captured in handleMessage below.
    const headerId = req.headers?.["mcp-session-id"] ?? req.headers?.["mcp-session-id".toLowerCase()];
    const sessionId = headerId || randomUUID();
    getOrCreateSession(sessionId, null);

    // Echo the session id back so clients can reuse it (Streamable HTTP).
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (code, headers = {}) => origWriteHead(code, { ...headers, "mcp-session-id": sessionId });

    // Read body
    const buffers = [];
    for await (const chunk of req) buffers.push(chunk);
    let body;
    try {
      body = JSON.parse(Buffer.concat(buffers).toString("utf-8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify(err(null, E.PARSE, "Invalid JSON")));
      return;
    }

    // Handle single request or batch
    const isBatch = Array.isArray(body);
    const messages = isBatch ? body : [body];
    const results = [];

    for (const msg of messages) {
      const result = await handleMessage(msg, sessionId);
      if (result !== null) results.push(result);
    }

    // A notification-only batch returns no body (204)
    if (results.length === 0) {
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(isBatch ? results : results[0]));
  };

  // Test seams (documented): let tests drive TTL eviction without waiting.
  handler._sessions = sessions;
  handler._evictStale = evictStale;
  return handler;
}

