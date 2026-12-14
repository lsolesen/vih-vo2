// sw.js — Sikker PWA Service Worker til VO2 & Laktat Test-Lab (v164)
const APP_VERSION = "v164";
const CACHE_NAME = "vo2-test-lab-v164";
const CDN_CACHE_NAME = "vo2-test-lab-cdn-v1";
const ALLOWED_CDN_ORIGINS = new Set([
  "https://cdn.sheetjs.com",
  "https://cdn.jsdelivr.net"
]);

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./assets/pwa-icon.svg",
  "./assets/default-logo.svg",
  "./data/sample-tests.json",
  "./css/base.css?v=164",
  "./css/layout.css?v=164",
  "./css/components.css?v=164",
  "./css/charts.css?v=164",
  "./css/feedback-print.css?v=164",
  "./js/anomaly-banner.js?v=164",
  "./js/app.js?v=164",
  "./js/charts-svg.js?v=164",
  "./js/cloud-sync.js?v=164",
  "./js/comparison.js?v=164",
  "./js/diagnostics.js?v=164",
  "./js/feedback-sheet.js?v=164",
  "./js/focus-guard.js?v=164",
  "./js/innocor-parser.js?v=164",
  "./js/ipad-helper.js?v=164",
  "./js/lactate-zones.js?v=164",
  "./js/physiology.js?v=164",
  "./js/qr-svg.js?v=164",
  "./js/srm-parser.js?v=164",
  "./js/storage.js?v=164",
  "./js/views/analysis-view.js?v=164",
  "./js/views/athletes-view.js?v=164",
  "./js/views/compare-view.js?v=164",
  "./js/views/comparison-view.js?v=164",
  "./js/views/data-view.js?v=164",
  "./js/views/diagnostics-view.js?v=164",
  "./js/views/innocor-view.js?v=164",
  "./js/views/lab-analytics-view.js?v=164",
  "./js/views/lactate-view.js?v=164",
  "./js/views/overview-report-view.js?v=164",
  "./js/views/overview-view.js?v=164",
  "./js/views/settings-view.js?v=164",
  "./js/views/setup-view.js?v=164",
  "./js/views/tests-hub-view.js?v=164",
  "./js/views/users-view.js?v=164",
  "./js/views/zones-view.js?v=164"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        PRECACHE_ASSETS.map((url) =>
          fetch(new Request(url, { cache: "reload" }))
            .then((resp) => (resp.ok ? cache.put(url, resp) : null))
            .catch(() => {})
        )
      )
    ).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (event.data.type === "GET_VERSION" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: APP_VERSION, cacheName: CACHE_NAME });
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== CDN_CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim()).then(async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        client.postMessage({ type: "SW_ACTIVATED", version: APP_VERSION });
      }
    })
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (!req || req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (!/^https?:$/.test(url.protocol)) return;

  // Cache-first for optional CDN helper scripts (SheetJS & html2canvas) so once used online, they also work offline
  if (ALLOWED_CDN_ORIGINS.has(url.origin)) {
    event.respondWith(
      caches.open(CDN_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const netResp = await fetch(req);
          if (netResp && (netResp.ok || netResp.type === "opaque")) {
            cache.put(req, netResp.clone()).catch(() => {});
          }
          return netResp;
        } catch {
          return new Response("Offline — CDN-bibliotek ikke i cache", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
        }
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) {
    return;
  }

  if (req.cache === "only-if-cached" && req.mode !== "same-origin") {
    return;
  }

  const isAppCode =
    req.mode === "navigate" ||
    url.pathname.endsWith(".js") ||
    url.pathname.endsWith(".css") ||
    url.pathname.endsWith(".html");

  event.respondWith(
    fetch(isAppCode ? new Request(req, { cache: "no-cache" }) : req)
      .then((networkResp) => {
        if (networkResp && networkResp.ok && networkResp.type === "basic") {
          const copy = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return networkResp;
      })
      .catch(async () => {
        const cached = (await caches.match(req)) || (await caches.match(req, { ignoreSearch: true }));
        if (cached) return cached;
        if (req.mode === "navigate") {
          const fallback = (await caches.match("./index.html")) || (await caches.match("./index.html", { ignoreSearch: true }));
          if (fallback) return fallback;
        }
        return new Response("Offline — ressource ikke i cache", {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      })
  );
});
