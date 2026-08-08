// Issue #59 acceptance test: MCP session tracking (TTL-based).
//
// Coverage:
//   - session created on first request; `mcp-session-id` echoed back
//   - same header reuses the session (lastSeen bumps, no duplicate)
//   - initialize captures clientInfo into the session
//   - auto-generated UUID when no header is sent
//   - evictStale() removes sessions idle past the 30-min TTL
//   - MAX_SESSIONS cap evicts the oldest beyond the limit
//   - sessions survive cleanup (in-memory), not restart (out of scope here)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Engine } from "./engine.js";
import { createMcpHandler } from "../mcp.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-mcp-session-"));
const mkdir = (rel) => fs.mkdirSync(path.join(root, rel), { recursive: true });
const w = (rel, body) => fs.writeFileSync(path.join(root, rel), body);
mkdir("Index");
w("Index/index.md", "# Index\n");
w("groups.md", "default: public\n");

const engine = new Engine(root, {
  adapter: { generate: async () => ({ content: "# x\n" }), embed: async () => [0] },
});
engine.sync();
const handler = createMcpHandler(engine);

let pass = 0;
const ok = (name) => { pass++; console.log(`  ok - ${name}`); };

/** Drive one JSON-RPC request; returns { result, error, header }. */
async function call(body, header) {
  let out = null;
  let respHeaders = {};
  await handler(
    { headers: header ?? {}, [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } },
    {
      writeHead(code, headers = {}) { this.code = code; respHeaders = headers; },
      end(b) { out = b; },
    },
    null
  );
  return { parsed: JSON.parse(out), header: respHeaders["mcp-session-id"] };
}

const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "test-client", version: "1.0" } } };
const LIST = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

// --- session creation + header echo + reuse --------------------------------
{
  const r1 = await call(INIT);
  const sid1 = r1.header;
  assert.ok(sid1 && /^[0-9a-f-]{36}$/.test(sid1), "session id echoed back (UUID shape)");
  const sessions = handler._sessions;
  assert.equal(sessions.size, 1, "one session after first request");
  const s = sessions.get(sid1);
  assert.ok(s, "session stored under echoed id");
  assert.deepEqual(s.clientInfo, { name: "test-client", version: "1.0" }, "clientInfo captured from initialize");
  ok("session created; mcp-session-id echoed; clientInfo captured");

  // Reuse: same header → same session, lastSeen bumped.
  const before = sessions.get(sid1).lastSeen;
  await new Promise((r) => setTimeout(r, 5));
  const r2 = await call(LIST, { "mcp-session-id": sid1 });
  assert.equal(r2.header, sid1, "same session id echoed on reuse");
  assert.equal(sessions.size, 1, "no new session on reuse");
  assert.ok(sessions.get(sid1).lastSeen > before, "lastSeen bumped on reuse");
  ok("header reuse keeps one session and bumps lastSeen");

  // A different header → a second session.
  await call(LIST, { "mcp-session-id": "second-session" });
  assert.equal(sessions.size, 2, "new header -> new session");
  ok("distinct header creates a distinct session");
}

// --- TTL eviction ----------------------------------------------------------
{
  const now = Date.now();
  // Fake a stale session: idle > 30min.
  const staleId = "stale-session";
  handler._sessions.set(staleId, { createdAt: now - 40 * 60 * 1000, lastSeen: now - 40 * 60 * 1000, clientInfo: null });
  handler._evictStale(now);
  assert.ok(!handler._sessions.has(staleId), "idle > 30min session evicted");
  // A recent session survives.
  const freshId = "fresh-session";
  handler._sessions.set(freshId, { createdAt: now, lastSeen: now, clientInfo: null });
  handler._evictStale(now);
  assert.ok(handler._sessions.has(freshId), "recent session survives eviction");
  ok("evictStale removes idle>30min sessions, keeps fresh ones");
}

// --- MAX_SESSIONS cap ------------------------------------------------------
{
  handler._sessions.clear();
  for (let i = 0; i < 100; i++) {
    handler._sessions.set(`cap-${i}`, { createdAt: Date.now(), lastSeen: 1000 + i, clientInfo: null });
  }
  // One new request pushes past the cap: oldest (lowest lastSeen) evicted.
  await call(LIST, { "mcp-session-id": "cap-trigger" });
  assert.equal(handler._sessions.size, 100, "sessions capped at 100");
  assert.ok(handler._sessions.has("cap-trigger"), "new session survives the cap");
  assert.ok(!handler._sessions.has("cap-0"), "oldest session evicted past the cap");
  ok("MAX_SESSIONS cap evicts the oldest beyond 100");
}

engine.close();
console.log(`\nISSUE #59: MCP session tracking — ${pass} checks passed.`);
