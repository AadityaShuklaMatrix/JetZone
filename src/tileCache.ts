const ESRI_TILE_HOSTS = new Set([
  'server.arcgisonline.com',
  'services.arcgisonline.com',
]);

const ESRI_WORLD_IMAGERY_PATH_RE =
  /^\/arcgis\/rest\/services\/World_Imagery\/MapServer\/tile\/\d+\/\d+\/\d+$/i;

/**
 * Returns true only for HTTPS Esri World Imagery XYZ tile URLs.
 * Keeps the Service Worker strictly scoped away from app assets, APIs, and WebSockets.
 */
export function isCacheableSatelliteTileUrl(urlStr: string): boolean {
  try {
    const url = new URL(urlStr);
    if (url.protocol !== 'https:') return false;
    if (!ESRI_TILE_HOSTS.has(url.hostname)) return false;
    return ESRI_WORLD_IMAGERY_PATH_RE.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Strips query parameters (such as `?token=...`) so rotated API keys still hit cached tiles.
 */
export function normalizeSatelliteTileCacheKey(urlStr: string): string {
  const url = new URL(urlStr);
  return `${url.origin}${url.pathname}`;
}

/**
 * Registers the bounded (~800-tile) client-side Esri satellite tile cache Service Worker.
 * Safe no-op in environments without Service Worker support.
 */
export function registerTileCacheWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/tile-cache-sw.js', { scope: '/' }).catch(() => {
      // Service Worker unavailable (e.g. private browsing or insecure context) — map still works normally
    });
  });
}
