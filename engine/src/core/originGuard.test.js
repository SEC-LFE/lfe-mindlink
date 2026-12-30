import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { checkRequest } from "./originGuard.js";
import { startServer } from "../server.js";

const req = (headers) => ({ headers });

test("loopback hosts without an Origin are allowed (curl, CLI, MCP clients)", () => {
  for (const host of ["127.0.0.1:7440", "localhost:7440", "[::1]:7440", "tauri.localhost"]) {
    assert.deepEqual(checkRequest(req({ host }), {}), { ok: true, corsOrigin: null }, host);
  }
});

test("foreign Host headers are rejected (DNS rebinding)", () => {
  assert.equal(checkRequest(req({ host: "evil.example:7440" }), {}).ok, false);
  assert.equal(checkRequest(req({}), {}).ok, false);
});

test("same-origin and Tauri origins are allowed and echoed", () => {
  assert.equal(checkRequest(req({ host: "127.0.0.1:7440", origin: "http://127.0.0.1:7440" }), {}).corsOrigin, "http://127.0.0.1:7440");
  assert.equal(checkRequest(req({ host: "127.0.0.1:7440", origin: "tauri://localhost" }), {}).corsOrigin, "tauri://localhost");
  assert.equal(checkRequest(req({ host: "127.0.0.1:7440", origin: "http://tauri.localhost" }), {}).ok, true);
});

test("other websites, other local ports and 'null' origins are rejected", () => {
  for (const origin of ["https://evil.example", "http://127.0.0.1:9999", "http://localhost:7440", "null"]) {
    assert.equal(checkRequest(req({ host: "127.0.0.1:7440", origin }), {}).ok, false, origin);
  }
});

test("env allow-lists extend the defaults", () => {
  const env = { MINDLINK_ALLOWED_HOSTS: "notes.lan", MINDLINK_ALLOWED_ORIGINS: "http://notes.lan:3000" };
  assert.equal(checkRequest(req({ host: "notes.lan:7440" }), env).ok, true);
  assert.equal(checkRequest(req({ host: "notes.lan:7440", origin: "http://notes.lan:3000" }), env).ok, true);
});

// ---- through the real server ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-origin-"));
fs.writeFileSync(path.join(root, "a.md"), "# A\n");
const server = await startServer(root, { port: 0, host: "127.0.0.1", noWatch: true });
const port = server.address().port;
const call = (method, p, headers = {}, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port, method, path: p, headers }, (res) => {
    let d = ""; res.on("data", (c) => (d += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
  });
  r.on("error", reject); if (body) r.write(body); r.end();
});

test("server: a foreign Origin can neither read nor write, and gets no CORS header", async () => {
  const evil = { Origin: "https://evil.example" };
  const read = await call("GET", "/api/note?path=a.md", evil);
  assert.equal(read.status, 403);
  assert.equal(read.headers["access-control-allow-origin"], undefined);
  const write = await call("POST", "/api/note/save", { ...evil, "Content-Type": "text/plain" }, JSON.stringify({ path: "a.md", content: "pwned" }));
  assert.equal(write.status, 403);
  assert.equal(fs.readFileSync(path.join(root, "a.md"), "utf8"), "# A\n");
  assert.equal((await call("OPTIONS", "/api/note/save", { ...evil, "Access-Control-Request-Method": "POST" })).status, 403);
});

test("server: a rebinding Host is rejected even without an Origin", async () => {
  assert.equal((await call("GET", "/api/health", { Host: "evil.example:7440" })).status, 403);
});

test("server: same-origin, Tauri and header-less clients still work, with an echoed (not wildcard) CORS origin", async () => {
  const own = await call("GET", "/api/health", { Origin: `http://127.0.0.1:${port}` });
  assert.equal(own.status, 200);
  assert.equal(own.headers["access-control-allow-origin"], `http://127.0.0.1:${port}`);
  assert.equal(own.headers.vary, "Origin");
  const tauri = await call("GET", "/api/health", { Origin: "tauri://localhost" });
  assert.equal(tauri.headers["access-control-allow-origin"], "tauri://localhost");
  const plain = await call("GET", "/api/health");
  assert.equal(plain.status, 200);
  assert.equal(plain.headers["access-control-allow-origin"], undefined);
});

test.after(() => server.close());
