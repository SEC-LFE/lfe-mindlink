// originGuard.js — the HTTP bridge's trust boundary.
//
// The bridge has no auth and is meant to be reachable only from the local
// machine. Binding to 127.0.0.1 is not enough: a browser will happily let any
// web page the user has open call http://127.0.0.1:<port> (and, with
// `Access-Control-Allow-Origin: *`, read the answer), and DNS rebinding can
// make a hostile hostname resolve to loopback. So every request is checked
// here, in one place, before any route runs:
//
//   1. Host must be a loopback name (or one listed in MINDLINK_ALLOWED_HOSTS)
//      — defeats DNS rebinding.
//   2. If the browser sent an Origin, it must be this server's own origin, the
//      Tauri webview origin, or one listed in MINDLINK_ALLOWED_ORIGINS
//      — defeats cross-site reads and writes. No Origin (curl, CLI, MCP
//      clients, same-origin navigations) is allowed.
//
// CORS headers are only ever echoed for an allowed Origin; never "*".

const DEFAULT_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "tauri.localhost"]);
const TAURI_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]);

const list = (v) => String(v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

function hostname(hostHeader) {
  const h = String(hostHeader ?? "").trim().toLowerCase();
  if (!h) return "";
  if (h.startsWith("[")) { const end = h.indexOf("]"); return end < 0 ? "" : h.slice(0, end + 1); }
  return h.split(":")[0];
}

/**
 * @param {{headers: Record<string,string|undefined>}} req
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ok:true, corsOrigin:string|null} | {ok:false, status:number, error:string}}
 */
export function checkRequest(req, env = process.env) {
  const allowedHosts = new Set([...DEFAULT_HOSTS, ...list(env.MINDLINK_ALLOWED_HOSTS)]);
  const host = hostname(req.headers.host);
  if (!host || !allowedHosts.has(host)) {
    return { ok: false, status: 403, error: "Forbidden: unexpected Host header" };
  }
  const origin = req.headers.origin;
  if (origin === undefined) return { ok: true, corsOrigin: null };

  const o = String(origin).toLowerCase();
  const sameOrigin = o === `http://${String(req.headers.host).toLowerCase()}`;
  const allowed = sameOrigin || TAURI_ORIGINS.has(o) || list(env.MINDLINK_ALLOWED_ORIGINS).includes(o);
  if (!allowed) return { ok: false, status: 403, error: "Forbidden: cross-origin request blocked" };
  return { ok: true, corsOrigin: String(origin) };
}

/** Headers to add to a response whose request passed checkRequest with an Origin. */
export function corsHeaders(corsOrigin) {
  if (!corsOrigin) return {};
  return {
    "Access-Control-Allow-Origin": corsOrigin,
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    Vary: "Origin",
  };
}
