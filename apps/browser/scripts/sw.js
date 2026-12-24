const SHELL = "__SHELL_VERSION__";
const ASSETS = __ASSET_LIST__;
const knownAssets = new Set(ASSETS);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then(async (cache) => {
    // Use bounded groups to avoid downloading the larger runtime files all at once.
    for (let start = 0; start < ASSETS.length; start += 8) {
      await cache.addAll(ASSETS.slice(start, start + 8));
    }
  }));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith("localats-shell-") && name !== SHELL)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const navigate = request.mode === "navigate";
  let path = url.pathname;
  if (navigate) {
    path = path.replace(/\/index\.html$/, "/");
    if (path === "/play") path = "/play/";
  }
  if (!knownAssets.has(path)) {
    if (navigate) event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(SHELL);
      const game = await cache.match("/play/");
      if (!game) return Response.error();
      const headers = new Headers(game.headers);
      headers.delete("Content-Encoding");
      headers.delete("Content-Length");
      return new Response(game.body, { status: 404, headers });
    }));
    return;
  }
  event.respondWith(caches.open(SHELL).then(async (cache) => {
    const entry = await cache.match(path);
    if (entry) return entry;
    // A controlled worker must never fetch inference code when an offline
    // audit loses a cached worker or runtime module during initialization.
    if (path.endsWith(".js") || path.endsWith(".mjs")) return Response.error();
    return fetch(request);
  }));
});
