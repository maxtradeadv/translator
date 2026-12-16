const CACHE = "translator-free-v12";
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) =>
        c.addAll([
          "/",
          "/app.js?v=12",
          "/local.mjs?v=12",
          "/pdf-overlay.mjs?v=12",
          "/manifest.json",
          "/icon.svg",
        ]),
      ),
  ),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((ks) =>
        Promise.all(
          ks
            .filter((k) => k.startsWith("translator-") && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  ),
);
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("fetch", (e) => {
  if (
    e.request.method === "GET" &&
    new URL(e.request.url).origin === location.origin &&
    !new URL(e.request.url).pathname.startsWith("/api/")
  )
    e.respondWith(
      fetch(e.request, { cache: "no-store" }).catch(() =>
        caches.match(e.request),
      ),
    );
});
