const CACHE_VERSION = 'yt-karaoke-cast-pwa-v-ed6798fc7f';
const MAX_CACHED_ASSETS = 48;
const APP_SHELL_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

function isSameOriginStaticAsset(url, scopeUrl) {
  if (url.origin !== scopeUrl.origin) return false;
  if (!url.pathname.startsWith(scopeUrl.pathname)) return false;
  if (url.pathname.startsWith('/api/')) return false;
  const rel = url.pathname.slice(scopeUrl.pathname.length);
  return (
    rel.startsWith('assets/') ||
    rel.startsWith('icons/') ||
    rel === 'manifest.webmanifest' ||
    rel === 'THIRD-PARTY-LICENSES.txt'
  );
}

async function pruneHashedAssetCache(cache, scopeUrl) {
  const keys = await cache.keys();
  const assetRequests = keys.filter((req) => {
    try {
      const parsed = new URL(req.url);
      return (
        parsed.origin === scopeUrl.origin &&
        parsed.pathname.startsWith(`${scopeUrl.pathname}assets/`)
      );
    } catch {
      return false;
    }
  });
  if (assetRequests.length <= MAX_CACHED_ASSETS) {
    return;
  }
  const excess = assetRequests.length - MAX_CACHED_ASSETS;
  await Promise.all(assetRequests.slice(0, excess).map((req) => cache.delete(req)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL_FILES))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('yt-karaoke-cast-pwa-') && key !== CACHE_VERSION)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const scopeUrl = new URL(self.registration.scope);
  let requestUrl;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return;
  }

  // Never intercept cross-origin requests (YouTube IFrame, ytimg, noembed, MQTT WSS, search relays)
  // or local /api/ routes so live TV casting and search are never blocked.
  if (requestUrl.origin !== scopeUrl.origin) return;
  if (requestUrl.pathname.startsWith('/api/')) return;
  if (!requestUrl.pathname.startsWith(scopeUrl.pathname)) return;

  // Network-first for HTML navigations so GitHub Pages updates appear immediately,
  // falling back to cached shell when offline.
  if (request.mode === 'navigate') {
    let cacheWritePromise = Promise.resolve();
    const networkResponse = fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          cacheWritePromise = caches
            .open(CACHE_VERSION)
            .then((cache) => cache.put('./index.html', copy))
            .catch(() => {});
        }
        return response;
      })
      .catch(() =>
        caches
          .match('./index.html')
          .then((cached) => cached || caches.match('./'))
          .then((fallback) => fallback || Response.error())
      );

    event.respondWith(networkResponse);
    event.waitUntil(networkResponse.then(() => cacheWritePromise).catch(() => {}));
    return;
  }

  // Cache-first with background refresh for same-origin hashed assets & icons.
  // Register event.waitUntil() synchronously while FetchEvent is active so repeat cache hits
  // never throw InvalidStateError after respondWith settles.
  if (isSameOriginStaticAsset(requestUrl, scopeUrl)) {
    const refreshPromise = fetch(request)
      .then(async (response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          try {
            const cache = await caches.open(CACHE_VERSION);
            await cache.put(request, copy);
            await pruneHashedAssetCache(cache, scopeUrl);
          } catch {
            // Ignore Cache Storage quota errors.
          }
        }
        return response;
      })
      .catch(() => null);

    event.waitUntil(refreshPromise.then(() => undefined));
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) {
          return cached;
        }
        return refreshPromise.then((res) => res || Response.error());
      })
    );
  }
});
