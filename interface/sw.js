// LFE Mindlink — service worker (issue #54 PWA shell).
// Pure client-side; the engine API (:7440) is never cached — NetworkFirst
// routes /api/ so live data always goes to a running engine, with the cached
// shell as the offline fallback UI (the page's own offline banner shows).
"use strict";

const VERSION = "mindlink-v9";
const SHELL = [
  "./",
  "./index.html",
  "./mindlink-ui.js",
  "./app.js",
  "./graphModel.js",
  "./cloudModel.js",
  "./groupsModel.js",
  "./groupsView.js",
  "./vaultModel.js",
  "./vaultView.js",
  "./engineModel.js",
  "./engineView.js",
  "./settingsHost.js",
  "./themeModel.js",
  "./themeView.js",
  "./fonts/inter-latin.woff2",
  "./fonts/jetbrains-mono-latin.woff2",
  "./manifest.json",
  "./icons/icon-128.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./lib/codemirror/mindlink-cm.js",
  "./lib/katex/katex.min.css",
  "./lib/katex/katex.min.js",
  "./lib/katex/auto-render.min.js",
  "./lib/katex/fonts/KaTeX_Main-Regular.woff2",
  "./lib/katex/fonts/KaTeX_Main-Bold.woff2",
  "./lib/katex/fonts/KaTeX_Main-Italic.woff2",
  "./lib/katex/fonts/KaTeX_Main-BoldItalic.woff2",
  "./lib/katex/fonts/KaTeX_Math-Italic.woff2",
  "./lib/katex/fonts/KaTeX_Math-BoldItalic.woff2",
  "./lib/katex/fonts/KaTeX_AMS-Regular.woff2",
  "./lib/katex/fonts/KaTeX_Size1-Regular.woff2",
  "./lib/katex/fonts/KaTeX_Size2-Regular.woff2",
  "./lib/katex/fonts/KaTeX_Size3-Regular.woff2",
  "./lib/katex/fonts/KaTeX_Size4-Regular.woff2",
  "./lib/mermaid/mermaid.min.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

// Activate: drop caches from older versions.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Same-origin only.
  if (url.origin !== self.location.origin) return;

  // API: NetworkFirst — engine must be running; never cache responses.
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      fetch(event.request).catch(() => {
        // Engine down: a clean 503 JSON so the page's own offline detection
        // (3 consecutive failures -> offline banner) kicks in naturally.
        return new Response(
          JSON.stringify({ error: "engine offline" }),
          { status: 503, headers: { "Content-Type": "application/json" } }
        );
      })
    );
    return;
  }

  // Static shell: CacheFirst with network fallback (files may not be cached yet).
  // Navigations fall back to the cached index.html when offline (offline banner).
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(() => caches.match("./index.html"))
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(VERSION).then((cache) => cache.put(event.request, copy));
        }
        return response;
      });
    })
  );
});
