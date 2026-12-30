// Issue #53: attachments backend (upload + asset serving).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../server.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mindlink-assets-"));
fs.mkdirSync(path.join(root, "Notes"));
fs.writeFileSync(path.join(root, "Notes/a.md"), "# A\n");
const server = await startServer(root, { port: 0, host: "127.0.0.1", noWatch: true });
const base = `http://127.0.0.1:${server.address().port}`;

// 1x1 transparent PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const upload = (note, name, data, type) => {
  const fd = new FormData();
  if (note) fd.append("note", note);
  fd.append("file", new Blob([data], { type }), name);
  return fetch(base + "/api/upload", { method: "POST", body: fd });
};

test("uploads a PNG, returns a url + markdown, and serves it with the right MIME", async () => {
  const r = await upload("Notes/a.md", "pic one.png", PNG, "image/png");
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.mime_type, "image/png");
  assert.match(j.url, /^\/assets\/Notes%252Fa\/pic%20one\.png$/);
  assert.equal(j.markdown, `![pic one.png](${j.url})`);
  const got = await fetch(base + j.url);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), "image/png");
  assert.equal(got.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG);
  assert.ok(fs.existsSync(path.join(root, ".mindlink/assets/Notes%2Fa/pic one.png")));
});

test("collision-safe names and per-note listing", async () => {
  const j = await (await upload("Notes/a.md", "pic one.png", PNG, "image/png")).json();
  assert.equal(j.filename, "pic one-1.png");
  const { assets } = await (await fetch(base + "/api/note/assets?path=" + encodeURIComponent("Notes/a.md"))).json();
  assert.equal(assets.length, 2);
});

test("rejects wrong type, mismatched content, unknown note, oversize and bad input", async () => {
  assert.equal((await upload("Notes/a.md", "x.exe", PNG, "application/octet-stream")).status, 400);
  assert.equal((await upload("Notes/a.md", "fake.png", Buffer.from("not a png"), "image/png")).status, 400);
  assert.equal((await upload("Notes/missing.md", "a.png", PNG, "image/png")).status, 400);
  assert.equal((await upload(null, "a.png", PNG, "image/png")).status, 400);
  assert.equal((await upload("Notes/a.md", "big.png", Buffer.concat([PNG, Buffer.alloc(11 * 1024 * 1024)]), "image/png")).status, 413);
  assert.equal((await fetch(base + "/api/upload", { method: "POST", body: "x" })).status, 400);
});

test("serves SVG safely and blocks path traversal", async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const j = await (await upload("Notes/a.md", "s.svg", svg, "image/svg+xml")).json();
  const got = await fetch(base + j.url);
  assert.equal(got.headers.get("content-type"), "image/svg+xml");
  assert.match(got.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal((await fetch(base + "/assets/..%2F..%2Findex.sqlite")).status, 404);
  assert.equal((await fetch(base + "/assets/Notes%2Fa%2Fnope.png")).status, 404);
});

test.after(() => server.close());
