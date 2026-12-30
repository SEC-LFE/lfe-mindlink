// api-contract.js — ZenNotes-inspired bridge-contract pattern.
//
// Single source of truth for every HTTP API route the engine serves.
// server.js matches against these definitions instead of bare magic strings;
// future MCP tools reuse the same contract. API.md is the human-readable
// counterpart; this file is the machine-readable one.

/**
 * @typedef {Object} RouteDef
 * @property {"GET"|"POST"} method
 * @property {string}  path        – URL path, possibly with :param placeholders
 * @property {string}  [pattern]   – regex source string for parameterised routes
 * @property {string}  [desc]      – human description
 * @property {string[]} [params]   – required body/query parameter names
 * @property {string}  [response]  – short note on response shape
 */

/** All API routes indexed by a stable CamelCase key. */
export const API_ROUTES = {
  // ── Health & settings ──────────────────────────────────────────────
  HEALTH:          { method: "GET",  path: "/api/health",  desc: "Server health + vault path + provider",              params: [] },
  SETTINGS_GET:    { method: "GET",  path: "/api/settings", desc: "Current per-vault settings + vault path",            params: [] },
  SETTINGS_POST:   { method: "POST", path: "/api/settings", desc: "Update per-vault settings (subset)",                 params: ["patch"] },
  VAULT:           { method: "POST", path: "/api/vault",    desc: "Switch active vault",                                params: ["path"] },
  EVENTS:          { method: "GET",  path: "/api/events",  desc: "SSE event stream for push notifications",             params: [] },

  // ── Reading ────────────────────────────────────────────────────────
  GRAPH:           { method: "GET",  path: "/api/graph",            desc: "Notes, links, pending, groups, folders" },
  NOTE:            { method: "GET",  path: "/api/note",             desc: "Raw note content by path query param",          params: ["path"] },
  SEARCH:          { method: "GET",  path: "/api/search",           desc: "Full-text search over file content",            params: ["q"] },
  UNLINKED:        { method: "GET",  path: "/api/unlinked",         desc: "Wikilink targets not yet in links table" },

  // ── Folders: hiding & revealing ────────────────────────────────────
  FOLDERS_HIDDEN:     { method: "POST", path: "/api/folders/hidden",     desc: "Set hidden folder list" },
  FOLDERS_REVEALED:   { method: "POST", path: "/api/folders/revealed",   desc: "Set revealed folder list" },
  FOLDERS_HIDDEN_CAND: { method: "GET",  path: "/api/folders/hidden-candidates", desc: "Scan for dot/hidden folders" },

  // ── Index maintenance ──────────────────────────────────────────────
  SYNC:            { method: "POST", path: "/api/sync",         desc: "Reconcile index from files + apply linkmap" },
  EMBED:           { method: "POST", path: "/api/embed",        desc: "Refresh semantic embeddings" },
  INDEX_FOLDERS:   { method: "POST", path: "/api/index-folders", desc: "Generate folder index.md files" },

  // ── Reset & wipe ──────────────────────────────────────────────────
  RESET_CANDIDATES: { method: "GET",  path: "/api/reset/candidates", desc: "List generated content candidates for reset" },
  RESET:            { method: "POST", path: "/api/reset",             desc: "Reset generated artifacts by path",          params: ["paths"] },
  WIPE:             { method: "POST", path: "/api/wipe",              desc: "Wipe specific notes by path",                params: ["paths"] },
  WIPE_ALL:         { method: "POST", path: "/api/wipe-all",          desc: "Destructive — delete every .md note" },

  // ── Creating notes (queued — two-tier rule) ───────────────────────
  CHAT:            { method: "POST", path: "/api/chat",     desc: "Intent-routed chat (add/edit/reply)",                params: ["message"] },
  ADD:             { method: "POST", path: "/api/add",      desc: "Draft new note via AI → approval queue",             params: ["description"] },
  NOTEBOOK:        { method: "POST", path: "/api/notebook",  desc: "Generate multi-note notebook on a topic",           params: ["topic"] },
  INGEST:          { method: "POST", path: "/api/ingest",    desc: "Start background file ingestion batch",             params: ["path"] },
  INGEST_STATUS:   { method: "GET",  path: "/api/ingest/status", desc: "Poll current/last ingest job progress" },

  // ── Approval queue ────────────────────────────────────────────────
  APPROVALS:       { method: "GET",  path: "/api/approvals",       desc: "List pending drafts" },
  APPROVALS_BATCH: { method: "POST", path: "/api/approvals/batch", desc: "Batch approve/discard",                         params: ["ids", "action"] },
  // Parameterised approval routes (matched via regex)
  APPROVAL_ACTION: { method: "POST", path: "/api/approvals/:id/:action", pattern: "^/api/approvals/(?<id>\\d+)/(?<action>approve|discard|update)$",
                    desc: "Approve/discard/update a single pending draft" },

  // ── Editing existing notes ─────────────────────────────────────────
  EDIT:            { method: "POST", path: "/api/edit",       desc: "AI-edit an existing note",                         params: ["path", "instruction"] },
  NOTE_SAVE:       { method: "POST", path: "/api/note/save",  desc: "Manual save (existing note only)",                  params: ["path", "content"] },
  TAGS:            { method: "POST", path: "/api/tags",       desc: "Set tags on a note",                                params: ["path", "tags"] },
  LINK:            { method: "POST", path: "/api/link",       desc: "Create manual link between two notes",              params: ["source", "target"] },
  AUTOLINK:        { method: "POST", path: "/api/autolink",   desc: "Auto-link wikilinks in an existing note body",      params: ["path"] },

  // ── Version history (issue #57): snapshots of existing-note content ────
  VERSIONS:        { method: "GET",  path: "/api/note/versions", desc: "List versions for a note",                       params: ["path"] },
  VERSION_GET:     { method: "GET",  path: "/api/note/versions/:id", pattern: "^/api/note/versions/(?<id>\\d+)$",
                     desc: "Full content of one version" },
  VERSION_RESTORE: { method: "POST", path: "/api/note/versions/:id/restore", pattern: "^/api/note/versions/(?<id>\\d+)/restore$",
                     desc: "Restore a note from a version (snapshots current first)" },

  // ── Attachments (issue #53): images/PDFs stored under .mindlink/assets ──
  UPLOAD:          { method: "POST", path: "/api/upload",       desc: "Upload an attachment (multipart: note + file); returns {url, markdown}", params: ["note", "file"] },
  NOTE_ASSETS:     { method: "GET",  path: "/api/note/assets",  desc: "List attachments of a note", params: ["path"] },
  ASSET_GET:       { method: "GET",  path: "/assets/:rel", pattern: "^/assets/(?<rel>.+)$", desc: "Serve an uploaded attachment" },

  // ── Tasks (issue #66): checkbox scan + toggle for the interface panel ──
  TASKS:           { method: "GET",  path: "/api/tasks",        desc: "All checkbox tasks across active notes (?all=1 includes archived)", params: ["all"] },
  TASK_TOGGLE:     { method: "POST", path: "/api/tasks/toggle", desc: "Toggle the checkbox on a 1-indexed line of a note", params: ["path", "line"] },

  // ── Templates (issue #47): structure guidance for AI drafting ──────────
  TEMPLATES:       { method: "GET",  path: "/api/templates", desc: "List template names in .mindlink/templates" },
  TEMPLATE_GET:    { method: "GET",  path: "/api/templates/:name", pattern: "^/api/templates/(?<name>[^/]+)$",
                     desc: "Get one template (frontmatter defaults + body)" },
  TEMPLATE_POST:   { method: "POST", path: "/api/templates/:name", pattern: "^/api/templates/(?<name>[^/]+)$",
                     desc: "Create or replace a template", params: ["content"] },
  TEMPLATE_DELETE: { method: "DELETE", path: "/api/templates/:name", pattern: "^/api/templates/(?<name>[^/]+)$",
                     desc: "Delete a template" },

  // ── Groups ─────────────────────────────────────────────────────────
  GROUPS_GET:      { method: "GET",  path: "/api/groups",        desc: "Get groups config + link violations" },
  GROUPS_POST:     { method: "POST", path: "/api/groups",        desc: "Save raw groups.md content",                     params: ["content"] },
  GROUPS_CONFIG:   { method: "POST", path: "/api/groups/config", desc: "Structured save from visual groups editor" },
  FOLDER_GROUP:    { method: "POST", path: "/api/folder/group",  desc: "Set default group for a folder",                 params: ["folder"] },
  NOTE_GROUP:      { method: "POST", path: "/api/note/group",    desc: "Set group on an individual note",                params: ["path"] },
  NOTE_STATUS:     { method: "POST", path: "/api/note/status", desc: "Set note status (active/archived/trashed)",       params: ["path", "status"] },
  NOTE_PIN:        { method: "POST", path: "/api/note/pin",    desc: "Pin or unpin a note",                              params: ["path", "pinned"] },
  NOTE_COLOR:      { method: "POST", path: "/api/note/color",  desc: "Set note color (CSS string or null)",              params: ["path", "color"] },

  // ── Lifecycle: trash & archive ──────────────────────────────────
  TRASH:           { method: "GET",  path: "/api/trash",       desc: "List trashed notes" },

  // ── MCP (Model Context Protocol) ─────────────────────────────────
  MCP:             { method: "POST", path: "/api/mcp",  desc: "MCP protocol endpoint (Streamable HTTP)", params: [] },
};

/** All route keys in a flat array, for iteration. */
export const ROUTE_KEYS = Object.keys(API_ROUTES);

/**
 * Match a (method, pathname) pair against the contract.
 * Returns { key, route, match? } on success, or null.
 * - Exact paths get a direct compare.
 * - Routes with a `pattern` field get a regex match with captures in `match`.
 */
export function matchRoute(method, pathname) {
  for (const key of ROUTE_KEYS) {
    const route = API_ROUTES[key];
    if (route.method !== method) continue;
    if (route.pattern) {
      const re = new RegExp(route.pattern);
      const m = pathname.match(re);
      if (m) {
        // Named captures become route params ({id, action}, {name}, ...).
        const params = {};
        for (const g in m.groups) params[g] = m.groups[g];
        return { key, route, params };
      }
    } else {
      if (route.path === pathname) return { key, route, params: {} };
    }
  }
  return null;
}
