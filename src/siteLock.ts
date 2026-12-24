export const OFFICIAL_GAME_URL = 'https://jetzone.fun/';

const ALLOWED_EXACT_HOSTS = new Set<string>([
  'jetzone.fun',
  'www.jetzone.fun',
  'localhost',
  '127.0.0.1',
  '[::1]',
  '::1',
]);

/**
 * O(1) hostname allowlist check used to block ripped/unblocked mirror copies
 * from running JetZone's frontend bundle on third-party domains.
 */
export function isAllowedHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) return false;
  if (ALLOWED_EXACT_HOSTS.has(normalized)) return true;
  // Allow official Cloudflare Workers preview/deployment subdomains
  if (normalized.endsWith('.workers.dev') && normalized.length > '.workers.dev'.length) {
    return true;
  }
  return false;
}

export function isEmbeddedInForeignFrame(win: Pick<Window, 'self' | 'top'>): boolean {
  try {
    return win.self !== win.top;
  } catch {
    // Cross-origin access to window.top throws SecurityError => embedded in a foreign iframe
    return true;
  }
}

/**
 * Enforces domain site-lock and iframe breakout at startup.
 * Returns true if the app is allowed to boot normally, or false if blocked
 * (after rendering an official JetZone redirect overlay).
 */
export function enforceSiteLock(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return true;
  }
  const hostOk = isAllowedHost(window.location.hostname);
  const foreignFrame = isEmbeddedInForeignFrame(window);
  if (hostOk && !foreignFrame) {
    return true;
  }

  // Render a minimal, zero-dependency Avionics redirect screen and halt boot
  const overlay = document.createElement('div');
  overlay.id = 'site-lock-overlay';
  overlay.setAttribute('role', 'alert');
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;' +
    'background:#050c08;color:#e2f7ea;font-family:ui-monospace,Consolas,monospace;padding:24px;text-align:center;';

  const card = document.createElement('div');
  card.style.cssText =
    'max-width:460px;border:1px solid #39ff88;background:#08150e;padding:28px 24px;' +
    'box-shadow:0 0 32px rgba(57,255,136,0.18);';

  const kicker = document.createElement('div');
  kicker.textContent = 'OFFICIAL JETZONE AIRSPACE';
  kicker.style.cssText = 'color:#39ff88;font-size:11px;letter-spacing:0.16em;margin-bottom:10px;';

  const title = document.createElement('h1');
  title.textContent = 'PLAY THE REAL JETZONE';
  title.style.cssText = 'font-size:20px;letter-spacing:0.08em;margin-bottom:12px;color:#f4fff8;';

  const desc = document.createElement('p');
  desc.textContent = foreignFrame
    ? 'JetZone cannot run inside third-party iframes. Launch the official full-screen game at jetzone.fun.'
    : 'This mirror is not an official JetZone server. Launch the real multiplayer game at jetzone.fun.';
  desc.style.cssText = 'font-size:13px;line-height:1.55;color:#9ce6b8;margin-bottom:20px;';

  const link = document.createElement('a');
  link.href = OFFICIAL_GAME_URL;
  link.target = '_top';
  link.rel = 'noopener noreferrer';
  link.textContent = '▶ LAUNCH JETZONE.FUN';
  link.style.cssText =
    'display:inline-block;padding:12px 22px;background:#39ff88;color:#03150a;' +
    'font-weight:800;font-size:13px;letter-spacing:0.12em;text-decoration:none;';

  card.append(kicker, title, desc, link);
  overlay.append(card);
  document.body.innerHTML = '';
  document.body.append(overlay);
  return false;
}
