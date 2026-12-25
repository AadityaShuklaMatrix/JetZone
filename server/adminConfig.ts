import { isAllowedOrigin, type AuthEnv } from './auth';
import type { ConfigStore } from './configStore';
import {
  DEFAULT_SERVER_GAME_CONFIG,
  cloneServerGameConfig,
  getDerivedServerLimits,
  resolveServerGameConfig,
  type PartialServerGameConfig,
  type ServerGameConfig,
} from './serverGameConfig';

export interface AdminConfigEnv extends AuthEnv {
  /** Private secret token required in `Authorization: Bearer <token>` for `/api/admin/*` */
  ADMIN_TOKEN?: string;
}

export interface AdminConfigCallbacks {
  onConfigApplied: (config: ServerGameConfig, version: number) => Promise<void> | void;
}

const ADMIN_FAIL_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_FAIL_MAX = 10;
const adminFailTracker = new Map<string, { count: number; resetAtMs: number }>();

export function resetAdminAuthRateLimitForTests(): void {
  adminFailTracker.clear();
}

function getClientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local'
  );
}

function isRateLimited(ip: string, now: number): boolean {
  const entry = adminFailTracker.get(ip);
  if (!entry) return false;
  if (now >= entry.resetAtMs) {
    adminFailTracker.delete(ip);
    return false;
  }
  return entry.count >= ADMIN_FAIL_MAX;
}

function recordAuthFailure(ip: string, now: number): void {
  if (adminFailTracker.size > 4096) {
    for (const [k, v] of adminFailTracker) {
      if (now >= v.resetAtMs) adminFailTracker.delete(k);
    }
  }
  const existing = adminFailTracker.get(ip);
  if (!existing || now >= existing.resetAtMs) {
    adminFailTracker.set(ip, { count: 1, resetAtMs: now + ADMIN_FAIL_WINDOW_MS });
  } else {
    existing.count += 1;
  }
}

/**
 * Constant-time UTF-8 string equality check to prevent timing attacks on ADMIN_TOKEN.
 */
function timingSafeEqualString(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function jsonNoStore(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

function renderAdminConfigHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>JetZone // Live Config Control</title>
  <style>
    :root {
      --bg: #050a0e;
      --panel: #0b141c;
      --border: #1d3647;
      --green: #39ff88;
      --amber: #f59e0b;
      --red: #ff4d5a;
      --text: #e2edf5;
      --muted: #7c97aa;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 13px;
    }
    .wrap { max-width: 1120px; margin: 0 auto; }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 14px;
      margin-bottom: 20px;
    }
    h1 { margin: 0; font-size: 18px; letter-spacing: 0.08em; color: var(--green); }
    .sub { color: var(--muted); font-size: 12px; margin-top: 4px; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      padding: 16px;
      margin-bottom: 16px;
    }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    input[type="password"], input[type="text"], input[type="number"] {
      background: #060d13;
      border: 1px solid var(--border);
      color: var(--text);
      padding: 8px 10px;
      font-family: inherit;
      font-size: 13px;
    }
    input[type="number"] { width: 120px; text-align: right; }
    input:focus { outline: 1px solid var(--green); border-color: var(--green); }
    button {
      background: rgba(57, 255, 136, 0.12);
      border: 1px solid var(--green);
      color: var(--green);
      padding: 8px 14px;
      font-family: inherit;
      font-weight: 700;
      letter-spacing: 0.05em;
      cursor: pointer;
    }
    button:hover { background: rgba(57, 255, 136, 0.24); }
    button.warn { border-color: var(--amber); color: var(--amber); background: rgba(245, 158, 11, 0.1); }
    button.danger { border-color: var(--red); color: var(--red); background: rgba(255, 77, 90, 0.1); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .status { margin-top: 10px; min-height: 18px; font-weight: 700; }
    .status.ok { color: var(--green); }
    .status.err { color: var(--red); }
    .sections { display: grid; grid-template-columns: repeat(auto-fit, minmax(330px, 1fr)); gap: 16px; }
    .section-title {
      color: var(--green);
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      border-bottom: 1px solid var(--border);
      padding-bottom: 8px;
      margin: 0 0 12px 0;
    }
    .field {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 5px 0;
      border-bottom: 1px dashed rgba(29, 54, 71, 0.5);
    }
    .field label { color: var(--text); font-size: 12px; }
    .field small { display: block; color: var(--muted); font-size: 10px; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border: 1px solid var(--border);
      color: var(--muted);
      font-size: 11px;
    }
    .badge.live { border-color: var(--green); color: var(--green); }
    .history-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 8px 0;
      border-bottom: 1px solid rgba(29, 54, 71, 0.5);
    }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>JETZONE // LIVE CONFIG CONTROL</h1>
        <div class="sub">Zero-disconnect D1 hot-reload. Private server tuning never leaves Cloudflare.</div>
      </div>
      <div class="row">
        <span id="ver-badge" class="badge">LOCKED</span>
        <button id="btn-lock" class="danger hidden" type="button">LOCK</button>
      </div>
    </header>

    <div id="auth-card" class="card">
      <div class="row">
        <input id="token-input" type="password" placeholder="Enter ADMIN_TOKEN..." style="flex:1; min-width:240px;" />
        <button id="btn-unlock" type="button">UNLOCK</button>
      </div>
      <div id="auth-status" class="status"></div>
    </div>

    <div id="editor" class="hidden">
      <div class="card">
        <div class="row" style="justify-content:space-between;">
          <div class="row" style="flex:1;">
            <input id="change-note" type="text" placeholder="Optional change note (e.g. faster boost event)" style="flex:1; min-width:220px;" maxlength="140" />
            <button id="btn-apply" type="button">APPLY LIVE (0ms DISCONNECT)</button>
          </div>
          <button id="btn-reset" class="warn" type="button">RESET DEFAULTS</button>
        </div>
        <div id="limits-bar" class="sub" style="margin-top:10px;"></div>
        <div id="save-status" class="status"></div>
      </div>

      <div id="sections" class="sections"></div>

      <div class="card" style="margin-top:16px;">
        <div class="section-title">VERSION HISTORY &amp; 1-CLICK ROLLBACK</div>
        <div id="history-list" class="sub">No saved versions yet (using code defaults).</div>
      </div>
    </div>
  </div>

  <script>
    const TOKEN_KEY = 'jz_admin_token';
    const SECTION_META = [
      { key: 'flight', title: 'Flight Physics (Client + Server Synced)' },
      { key: 'weapons', title: 'Weapons & Hitbox (Damage/Hitbox Private)' },
      { key: 'bots', title: 'Bot Intercepts (100% Private Server)' },
      { key: 'fleet', title: 'Fleet & Health (Cleanup Timers Private)' },
      { key: 'map', title: 'Map & Territory' },
      { key: 'server', title: 'Server & Anti-Cheat (100% Private Server)' },
    ];

    let state = null;
    const $ = (id) => document.getElementById(id);

    function getToken() { return sessionStorage.getItem(TOKEN_KEY) || ''; }

    async function api(path, opts = {}) {
      const headers = Object.assign({ 'Authorization': 'Bearer ' + getToken() }, opts.headers || {});
      if (opts.body) headers['Content-Type'] = 'application/json';
      const res = await fetch(path, Object.assign({}, opts, { headers }));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      return data;
    }

    function renderEditor() {
      $('ver-badge').textContent = state.version > 0 ? ('ACTIVE v' + state.version) : 'DEFAULTS (v0)';
      $('ver-badge').className = 'badge live';
      $('limits-bar').textContent =
        'Auto-Derived Server Ceilings -> Max Jet Speed: ' + state.limits.maxJetSpeedKmh +
        ' km/h | Max Bullet Speed: ' + state.limits.bulletMaxSpeedKmh +
        ' km/h | Repair/Tick: +' + state.limits.repairHpPerTick + ' HP';

      const container = $('sections');
      container.innerHTML = '';
      for (const sec of SECTION_META) {
        const card = document.createElement('div');
        card.className = 'card';
        const h = document.createElement('div');
        h.className = 'section-title';
        h.textContent = sec.title;
        card.appendChild(h);

        const obj = state.config[sec.key] || {};
        const defs = state.defaults[sec.key] || {};
        for (const [field, val] of Object.entries(obj)) {
          const row = document.createElement('div');
          row.className = 'field';
          const lbl = document.createElement('label');
          lbl.innerHTML = field + '<small>default: ' + String(defs[field]) + '</small>';
          row.appendChild(lbl);

          if (typeof val === 'boolean') {
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = val;
            cb.dataset.section = sec.key;
            cb.dataset.field = field;
            row.appendChild(cb);
          } else {
            const inp = document.createElement('input');
            inp.type = 'number';
            inp.step = Number.isInteger(val) ? '1' : 'any';
            inp.value = String(val);
            inp.dataset.section = sec.key;
            inp.dataset.field = field;
            row.appendChild(inp);
          }
          card.appendChild(row);
        }
        container.appendChild(card);
      }

      const hist = $('history-list');
      if (!state.history || state.history.length === 0) {
        hist.textContent = 'No saved versions yet (currently running code defaults).';
      } else {
        hist.innerHTML = '';
        for (const item of state.history) {
          const row = document.createElement('div');
          row.className = 'history-item';
          const info = document.createElement('div');
          const when = new Date(item.createdAtMs).toLocaleString();
          info.innerHTML = '<strong>v' + item.version + '</strong> — ' +
            (item.note ? item.note.replace(/</g, '&lt;') : 'No note') +
            ' <span style="color:var(--muted);">(' + when + ')</span>';
          row.appendChild(info);

          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'warn';
          btn.textContent = item.version === state.version ? 'CURRENT' : 'ROLLBACK TO v' + item.version;
          btn.disabled = item.version === state.version;
          btn.onclick = () => rollbackTo(item.version);
          row.appendChild(btn);
          hist.appendChild(row);
        }
      }
    }

    function collectConfig() {
      const out = {};
      document.querySelectorAll('#sections input[data-section]').forEach((el) => {
        const s = el.dataset.section;
        const f = el.dataset.field;
        if (!out[s]) out[s] = {};
        if (el.type === 'checkbox') out[s][f] = el.checked;
        else out[s][f] = Number(el.value);
      });
      return out;
    }

    async function loadConfig() {
      state = await api('/api/admin/config');
      $('auth-card').classList.add('hidden');
      $('editor').classList.remove('hidden');
      $('btn-lock').classList.remove('hidden');
      renderEditor();
    }

    async function rollbackTo(version) {
      $('save-status').textContent = 'Rolling back to v' + version + '...';
      $('save-status').className = 'status';
      try {
        state = await api('/api/admin/config/rollback', {
          method: 'POST',
          body: JSON.stringify({ version }),
        });
        renderEditor();
        $('save-status').textContent = 'Rolled back cleanly -> now live on v' + state.version + ' (0ms player disconnect).';
        $('save-status').className = 'status ok';
      } catch (err) {
        $('save-status').textContent = 'Error: ' + err.message;
        $('save-status').className = 'status err';
      }
    }

    $('btn-unlock').onclick = async () => {
      const tok = $('token-input').value.trim();
      if (!tok) return;
      sessionStorage.setItem(TOKEN_KEY, tok);
      $('auth-status').textContent = 'Authenticating...';
      $('auth-status').className = 'status';
      try {
        await loadConfig();
      } catch (err) {
        sessionStorage.removeItem(TOKEN_KEY);
        $('auth-status').textContent = err.message;
        $('auth-status').className = 'status err';
      }
    };

    $('btn-lock').onclick = () => {
      sessionStorage.removeItem(TOKEN_KEY);
      $('token-input').value = '';
      $('editor').classList.add('hidden');
      $('btn-lock').classList.add('hidden');
      $('auth-card').classList.remove('hidden');
      $('ver-badge').textContent = 'LOCKED';
      $('ver-badge').className = 'badge';
    };

    $('btn-apply').onclick = async () => {
      $('save-status').textContent = 'Saving to D1 & hot-reloading live server...';
      $('save-status').className = 'status';
      try {
        state = await api('/api/admin/config', {
          method: 'PUT',
          body: JSON.stringify({
            config: collectConfig(),
            note: $('change-note').value.trim(),
          }),
        });
        $('change-note').value = '';
        renderEditor();
        $('save-status').textContent = 'Applied live as v' + state.version + ' (0ms disconnect for all online pilots).';
        $('save-status').className = 'status ok';
      } catch (err) {
        $('save-status').textContent = 'Error: ' + err.message;
        $('save-status').className = 'status err';
      }
    };

    $('btn-reset').onclick = async () => {
      if (!confirm('Reset all live values back to code defaults?')) return;
      $('save-status').textContent = 'Resetting to defaults...';
      try {
        state = await api('/api/admin/config/rollback', {
          method: 'POST',
          body: JSON.stringify({ resetDefaults: true }),
        });
        renderEditor();
        $('save-status').textContent = 'Defaults applied live as v' + state.version + '.';
        $('save-status').className = 'status ok';
      } catch (err) {
        $('save-status').textContent = 'Error: ' + err.message;
        $('save-status').className = 'status err';
      }
    };

    if (getToken()) {
      loadConfig().catch(() => sessionStorage.removeItem(TOKEN_KEY));
    }
  </script>
</body>
</html>`;
}

export async function handleAdminConfigRequest(
  request: Request,
  store: ConfigStore,
  env: AdminConfigEnv,
  callbacks: AdminConfigCallbacks
): Promise<Response> {
  const url = new URL(request.url);

  // Serve the private HTML shell (it has zero embedded secrets and requires Bearer token to load data)
  if (url.pathname === '/admin/config' && request.method === 'GET') {
    return new Response(renderAdminConfigHtml(), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    });
  }

  // Fail closed if ADMIN_TOKEN is not configured
  const expectedToken = env.ADMIN_TOKEN?.trim() ?? '';
  if (!expectedToken) {
    return jsonNoStore(
      { error: 'Admin config API is disabled until ADMIN_TOKEN secret is configured.' },
      503
    );
  }

  const now = Date.now();
  const ip = getClientIp(request);
  if (isRateLimited(ip, now)) {
    return jsonNoStore({ error: 'Too many failed admin auth attempts. Try again later.' }, 429);
  }

  // Verify Bearer token in constant time
  const authHeader = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const providedToken = match?.[1]?.trim() ?? '';
  if (!providedToken || !timingSafeEqualString(providedToken, expectedToken)) {
    recordAuthFailure(ip, now);
    return jsonNoStore({ error: 'Unauthorized' }, 401);
  }

  // CSRF / Origin check on mutating admin requests
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    if (!isAllowedOrigin(request, env)) {
      return jsonNoStore({ error: 'Forbidden origin' }, 403);
    }
  }

  if (url.pathname === '/api/admin/config' && request.method === 'GET') {
    const latest = await store.getLatest();
    const activeConfig = latest ? latest.config : cloneServerGameConfig(DEFAULT_SERVER_GAME_CONFIG);
    const history = await store.listHistory(20);
    return jsonNoStore({
      version: latest?.version ?? 0,
      config: activeConfig,
      defaults: DEFAULT_SERVER_GAME_CONFIG,
      limits: getDerivedServerLimits(activeConfig),
      history,
    });
  }

  if (url.pathname === '/api/admin/config' && request.method === 'PUT') {
    let body: { config?: PartialServerGameConfig; note?: string };
    try {
      body = (await request.json()) as { config?: PartialServerGameConfig; note?: string };
    } catch {
      return jsonNoStore({ error: 'Invalid JSON body' }, 400);
    }
    if (!body || typeof body !== 'object' || !body.config || typeof body.config !== 'object') {
      return jsonNoStore({ error: 'Missing config object' }, 400);
    }

    const latest = await store.getLatest();
    const base = latest ? latest.config : DEFAULT_SERVER_GAME_CONFIG;
    // Merge incoming partial updates onto the currently active config so partial PUTs don't wipe other fields
    const mergedOverrides: PartialServerGameConfig = {
      flight: { ...base.flight, ...(body.config.flight ?? {}) },
      weapons: { ...base.weapons, ...(body.config.weapons ?? {}) },
      fleet: { ...base.fleet, ...(body.config.fleet ?? {}) },
      bots: { ...base.bots, ...(body.config.bots ?? {}) },
      map: { ...base.map, ...(body.config.map ?? {}) },
      server: { ...base.server, ...(body.config.server ?? {}) },
    };
    const resolved = resolveServerGameConfig(mergedOverrides);
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 140) : '';
    const saved = await store.saveVersion(resolved, note, 'admin');
    await callbacks.onConfigApplied(saved.config, saved.version);
    const history = await store.listHistory(20);
    return jsonNoStore({
      version: saved.version,
      config: saved.config,
      defaults: DEFAULT_SERVER_GAME_CONFIG,
      limits: getDerivedServerLimits(saved.config),
      history,
    });
  }

  if (url.pathname === '/api/admin/config/rollback' && request.method === 'POST') {
    let body: { version?: number; resetDefaults?: boolean };
    try {
      body = (await request.json()) as { version?: number; resetDefaults?: boolean };
    } catch {
      return jsonNoStore({ error: 'Invalid JSON body' }, 400);
    }

    let nextConfig: ServerGameConfig;
    let note: string;
    if (body?.resetDefaults === true) {
      nextConfig = cloneServerGameConfig(DEFAULT_SERVER_GAME_CONFIG);
      note = 'Reset to code defaults';
    } else if (typeof body?.version === 'number' && Number.isInteger(body.version) && body.version > 0) {
      const target = await store.getVersion(body.version);
      if (!target) {
        return jsonNoStore({ error: `Version v${body.version} not found` }, 404);
      }
      nextConfig = target.config;
      note = `Rollback to v${body.version}`;
    } else {
      return jsonNoStore({ error: 'Provide a valid version number or resetDefaults: true' }, 400);
    }

    const saved = await store.saveVersion(nextConfig, note, 'admin');
    await callbacks.onConfigApplied(saved.config, saved.version);
    const history = await store.listHistory(20);
    return jsonNoStore({
      version: saved.version,
      config: saved.config,
      defaults: DEFAULT_SERVER_GAME_CONFIG,
      limits: getDerivedServerLimits(saved.config),
      history,
    });
  }

  return jsonNoStore({ error: 'Not found' }, 404);
}
