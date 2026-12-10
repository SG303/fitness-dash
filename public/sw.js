// Keeps the app shell (page, scripts, styles, fonts, icons) available offline.
// The build replaces VERSION and PRECACHE (see vite.config.ts), so every release
// installs a new worker with its own cache. Training data, the log service and
// the Withings service are never handled here: /data/, /api/ and /withings/
// always go to the network.
const VERSION = 'dev';
const PRECACHE = ['/'];
const CACHE = `fitness-dash-${VERSION}`;

// The whole shell goes into a new cache; if one file fails, the install fails and the old worker stays.
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

// Pages and files come from this release's cache, which only `install` writes; the network fills gaps.
async function fromCache(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request.mode === 'navigate' ? '/' : request, { ignoreSearch: request.mode === 'navigate' });
  return cached ?? fetch(request);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // /withings/ belongs to the sync service: its redirects to Withings must reach the browser untouched.
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/data/') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/withings')
  )
    return;
  event.respondWith(fromCache(request));
});
