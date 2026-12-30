// Run: node interface/__mdrender_test.mjs — extended reader markdown (tables, callouts, lists, tasks, links).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const win = {};
new Function("window", readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "mindlink-ui.js"), "utf-8"))(win);
const md = win.MindlinkUI.mdToHtml;

let h = md("| A | B |\n|---|---|\n| [[SLA\\|Service Level Agreement]] | `x` |\n");
assert.match(h, /<table><thead><tr><th>A<\/th><th>B<\/th><\/tr><\/thead>/);
assert.match(h, /<td><span class="wl"[^>]*data-target="SLA">Service Level Agreement<\/span><\/td><td><code>x<\/code><\/td>/, "escaped-pipe wikilink survives inside a table cell");

h = md("> [!tip] Exam note\n> Know the ports.\n");
assert.match(h, /<blockquote class="callout callout-tip"><div class="callout-title">Exam note<\/div><div>Know the ports\.<\/div><\/blockquote>/);

h = md("1. first\n2. second\n- [ ] todo\n- [x] done\n");
assert.match(h, /<li[^>]*>first<\/li>/);
assert.match(h, /<input type="checkbox" disabled> todo/);
assert.match(h, /<input type="checkbox" disabled checked> done/);

h = md("*italic* and [site](https://example.com/a?b=1) and ---\n\n---\n");
assert.match(h, /<i>italic<\/i>/);
assert.match(h, /<a href="https:\/\/example\.com\/a\?b=1" target="_blank" rel="noopener noreferrer">site<\/a>/);
assert.match(h, /<hr>/);

assert.doesNotMatch(md("<script>alert(1)</script>"), /<script>/, "still HTML-escaped");
console.log("mdrender ok");

// lineDiff (version history view)
{
  const d = win.MindlinkUI.lineDiff("a\nb\nc", "a\nc\nd");
  assert.deepEqual(d.map((x) => x.type + ":" + x.text), ["same:a", "del:b", "same:c", "add:d"]);
  assert.deepEqual(win.MindlinkUI.lineDiff("x", "x").map((x) => x.type), ["same"]);
  console.log("lineDiff ok");
}

// attachments (issue #67): uploaded images render inline, external images do not
{
  const h = win.MindlinkUI.mdToHtml("![a pic](/assets/Notes%252Fa/pic%20one.png) and [doc](/assets/x/d.pdf)\n\n![evil](https://evil.example/x.png)\n![js](javascript:alert(1))");
  assert.match(h, /<img class="md-img" src="\/assets\/Notes%252Fa\/pic%20one\.png" alt="a pic" loading="lazy">/);
  assert.match(h, /<a href="\/assets\/x\/d\.pdf" target="_blank" rel="noopener noreferrer">doc<\/a>/);
  assert.doesNotMatch(h, /<img[^>]*evil\.example/, "remote images are not auto-loaded");
  assert.doesNotMatch(h, /href="javascript:/);
  console.log("attachment render ok");
}
