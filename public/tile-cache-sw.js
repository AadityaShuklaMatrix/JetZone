// JetZone bounded client-side cache for Esri World Imagery satellite tiles.
// Strictly scoped to Esri World_Imagery tile URLs only — never intercepts app HTML/JS/CSS, /api/, or /ws.

const CACHE_NAME = 'jetzone-esri-tiles-v1';
const MAX_CACHED_TILES = 800;
const TRIM_BATCH_SIZE = 80;

let pendingWrites = 0;

function isEsriImageryTile(url) {
  if (url.protocol !== 'https:') return false;
  if (
    url.hostname !== 'server.arcgisonline.com' &&
    url.hostname !== 'services.arcgisonline.com'
  ) {
    return false;
  }
  return /^\/arcgis\/rest\/services\/World_Imagery\/MapServer\/tile\/\d+\/\d+\/\d+$/i.test(
    url.pathname
  );
}

async function trimTileCache(cache) {
  const keys = await cache.keys();
  if (keys.length <= MAX_CACHED_TILES) return;
  const excess = keys.length - MAX_CACHED_TILES + TRIM_BATCH_SIZE;
  const toDelete = keys.slice(0, Math.min(excess, keys.length));
  await Promise.all(toDelete.map((req) => cache.delete(req)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith('jetzone-esri-tiles-') && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (!isEsriImageryTile(url)) return;

  // Normalize cache key without query token so rotated keys still reuse cached tiles
  const cacheKey = `${url.origin}${url.pathname}`;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(cacheKey);
      if (cached) {
        return cached;
      }

      const networkResponse = await fetch(req);
      if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
        const clone = networkResponse.clone();
        event.waitUntil(
          (async () => {
            try {
              await cache.put(cacheKey, clone);
              pendingWrites += 1;
              if (pendingWrites >= 25) {
                pendingWrites = 0;
                await trimTileCache(cache);
              }
            } catch {
              // Ignore quota errors on storage-constrained devices
            }
          })()
        );
      }
      return networkResponse;
    })()
  );
});
