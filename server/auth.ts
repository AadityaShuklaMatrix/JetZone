import type { AuthMeResponse, AuthUser } from '../src/netProtocol';
import { DEFAULT_AIRCRAFT_ID, DEFAULT_SKIN_ID, isValidAircraftSkin } from '../src/aircraftCatalog';
import { createWorldAccountStore, isAccountBlocked, type AccountStore } from './accountStore';
import { GameWorldCore, type UserAccount } from './gameWorld';

export type AuthStoreInput = AccountStore | GameWorldCore;

function resolveAccountStore(storeOrWorld: AuthStoreInput): AccountStore {
  if (storeOrWorld instanceof GameWorldCore) {
    return createWorldAccountStore(storeOrWorld);
  }
  return storeOrWorld;
}

export const SESSION_COOKIE_NAME = 'jetzone_session';
export const OAUTH_STATE_COOKIE_NAME = 'jetzone_oauth_state';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const GUEST_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const PBKDF2_ITERATIONS = 100_000;
const MAX_PASSWORD_LEN = 128;
const RATE_LIMIT_WINDOW_MS = 60_000;
const LOGIN_MAX_PER_WINDOW = 10;
const REGISTER_MAX_PER_WINDOW = 5;
const GUEST_MAX_PER_WINDOW = 5;

const authRateBuckets = new Map<string, number[]>();

export function resetAuthRateLimiterForTests(): void {
  authRateBuckets.clear();
}

function checkRateLimit(bucketKey: string, maxRequests: number, nowMs = Date.now()): boolean {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const existing = authRateBuckets.get(bucketKey);
  const recent = existing ? existing.filter((ts) => ts > cutoff) : [];
  if (recent.length >= maxRequests) {
    authRateBuckets.set(bucketKey, recent);
    return false;
  }
  recent.push(nowMs);
  authRateBuckets.set(bucketKey, recent);
  // Keep map bounded
  if (authRateBuckets.size > 2000) {
    for (const [k, v] of authRateBuckets) {
      if (v.length === 0 || v[v.length - 1] <= cutoff) {
        authRateBuckets.delete(k);
      }
    }
  }
  return true;
}

function getClientKey(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return 'local';
}

export function isAllowedOrigin(request: Request, env: AuthEnv): boolean {
  const originHeader = request.headers.get('origin');
  if (!originHeader) return true;
  try {
    const reqUrl = new URL(request.url);
    const allowed = new Set<string>([`${reqUrl.protocol}//${reqUrl.host}`]);
    if (env.APP_ORIGIN) {
      allowed.add(new URL(env.APP_ORIGIN).origin);
    }
    return allowed.has(new URL(originHeader).origin);
  } catch {
    return false;
  }
}

export interface AuthEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  APP_ORIGIN?: string;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const len = Math.floor(hex.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function generateToken(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 10_000) return false;
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    expected.length * 8
  );
  return constantTimeEqual(new Uint8Array(bits), expected);
}

export function parseCookies(cookieHeader: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) return cookies;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

export function buildSessionCookie(token: string, isHttps: boolean, ttlMs = SESSION_TTL_MS): string {
  const maxAge = Math.floor(ttlMs / 1000);
  const secure = isHttps ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function buildClearSessionCookie(isHttps: boolean): string {
  const secure = isHttps ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function buildOAuthStateCookie(state: string, isHttps: boolean): string {
  const secure = isHttps ? '; Secure' : '';
  return `${OAUTH_STATE_COOKIE_NAME}=${encodeURIComponent(state)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`;
}

function buildClearOAuthStateCookie(isHttps: boolean): string {
  const secure = isHttps ? '; Secure' : '';
  return `${OAUTH_STATE_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function sanitizeCallsign(raw: string | undefined, email: string): string {
  const base = (raw && raw.trim()) || email.split('@')[0] || 'PILOT';
  const cleaned = base
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
  return cleaned.length >= 2 ? cleaned : 'PILOT';
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string | string[]>): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item);
      } else {
        headers.set(k, v);
      }
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function toAuthUser(account: UserAccount): AuthUser {
  const rawAircraft = account.activeAircraftId ?? DEFAULT_AIRCRAFT_ID;
  const rawSkin = account.activeSkinId ?? DEFAULT_SKIN_ID;
  const valid = isValidAircraftSkin(rawAircraft, rawSkin);
  return {
    id: account.id,
    email: account.authProvider === 'guest' ? '' : account.email,
    callsign: account.callsign,
    authProvider: account.authProvider,
    isGuest: account.authProvider === 'guest',
    activeAircraftId: valid ? rawAircraft : DEFAULT_AIRCRAFT_ID,
    activeSkinId: valid ? rawSkin : DEFAULT_SKIN_ID,
  };
}

function generateGuestCallsign(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `GUEST-${suffix}`;
}

async function getSessionAccountFromCookie(
  cookieHeader: string | null,
  store: AccountStore
): Promise<{ account: UserAccount; tokenHash: string } | null> {
  const cookies = parseCookies(cookieHeader);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const account = await store.getAccountBySessionHash(tokenHash, now);
  if (!account) return null;
  if (isAccountBlocked(account, now).blocked) {
    return null;
  }
  return { account, tokenHash };
}

export async function authenticateAccount(
  cookieHeader: string | null,
  storeOrWorld: AuthStoreInput
): Promise<UserAccount | null> {
  const store = resolveAccountStore(storeOrWorld);
  const found = await getSessionAccountFromCookie(cookieHeader, store);
  return found ? found.account : null;
}

export async function authenticateRequest(
  cookieHeader: string | null,
  storeOrWorld: AuthStoreInput
): Promise<AuthUser | null> {
  const account = await authenticateAccount(cookieHeader, storeOrWorld);
  if (!account) return null;
  return toAuthUser(account);
}

export async function handleAuthRequest(
  request: Request,
  storeOrWorld: AuthStoreInput,
  env: AuthEnv
): Promise<Response> {
  const store = resolveAccountStore(storeOrWorld);
  const url = new URL(request.url);
  const pathname = url.pathname;
  const isHttps = url.protocol === 'https:';
  const googleEnabled = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const origin = env.APP_ORIGIN || `${url.protocol}//${url.host}`;

  if (request.method === 'POST' && !isAllowedOrigin(request, env)) {
    return jsonResponse({ error: 'Cross-site request blocked.' }, 403);
  }

  if (pathname === '/api/auth/me' && request.method === 'GET') {
    const user = await authenticateRequest(request.headers.get('cookie'), store);
    const body: AuthMeResponse = {
      authenticated: Boolean(user),
      user,
      googleEnabled,
    };
    return jsonResponse(body);
  }

  if (pathname === '/api/auth/guest' && request.method === 'POST') {
    await store.pruneExpiredGuests(Date.now());
    const existing = await getSessionAccountFromCookie(request.headers.get('cookie'), store);
    if (existing) {
      return jsonResponse({
        authenticated: true,
        user: toAuthUser(existing.account),
        googleEnabled,
      });
    }

    const clientKey = getClientKey(request);
    if (!checkRateLimit(`guest:${clientKey}`, GUEST_MAX_PER_WINDOW)) {
      return jsonResponse({ error: 'Too many guest sessions created. Please wait a minute and try again.' }, 429);
    }

    const callsign = generateGuestCallsign();
    const guestEmail = `guest_${generateToken(8)}@guest.jetzone.local`;
    const account = await store.createAccount({
      email: guestEmail,
      callsign,
      passwordHash: null,
      authProvider: 'guest',
    });

    const rawToken = generateToken(32);
    const tokenHash = await sha256Hex(rawToken);
    await store.createSession(tokenHash, account.id, Date.now() + GUEST_SESSION_TTL_MS);

    return jsonResponse(
      { authenticated: true, user: toAuthUser(account), googleEnabled },
      201,
      { 'Set-Cookie': buildSessionCookie(rawToken, isHttps, GUEST_SESSION_TTL_MS) }
    );
  }

  if (pathname === '/api/auth/register' && request.method === 'POST') {
    const clientKey = getClientKey(request);
    if (!checkRateLimit(`reg:${clientKey}`, REGISTER_MAX_PER_WINDOW)) {
      return jsonResponse({ error: 'Too many signup attempts. Please wait a minute and try again.' }, 429);
    }

    let payload: { email?: string; password?: string; callsign?: string };
    try {
      payload = (await request.json()) as { email?: string; password?: string; callsign?: string };
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }

    const email = normalizeEmail(payload.email ?? '');
    const password = payload.password ?? '';
    if (!isValidEmail(email)) {
      return jsonResponse({ error: 'Please enter a valid email address.' }, 400);
    }
    if (password.length < 8) {
      return jsonResponse({ error: 'Password must be at least 8 characters long.' }, 400);
    }
    if (password.length > MAX_PASSWORD_LEN) {
      return jsonResponse({ error: 'Password is too long.' }, 400);
    }

    if (await store.findAccountByEmail(email)) {
      return jsonResponse({ error: 'An account with this email already exists. Please sign in.' }, 409);
    }

    const callsign = sanitizeCallsign(payload.callsign, email);
    const passwordHash = await hashPassword(password);

    // If the caller is currently playing as a guest, promote their live account in-place
    // so their territories, jets, and active WebSocket stay intact.
    const existingSession = await getSessionAccountFromCookie(request.headers.get('cookie'), store);
    let account: UserAccount | null = null;
    if (existingSession && existingSession.account.authProvider === 'guest') {
      account = await store.promoteGuestAccount(existingSession.account.id, {
        email,
        callsign,
        passwordHash,
        authProvider: 'email',
      });
      if (account) {
        await store.deleteSession(existingSession.tokenHash);
      }
    }
    if (!account) {
      account = await store.createAccount({
        email,
        callsign,
        passwordHash,
        authProvider: 'email',
      });
    }

    const rawToken = generateToken(32);
    const tokenHash = await sha256Hex(rawToken);
    await store.createSession(tokenHash, account.id, Date.now() + SESSION_TTL_MS);

    return jsonResponse(
      { authenticated: true, user: toAuthUser(account), googleEnabled },
      201,
      { 'Set-Cookie': buildSessionCookie(rawToken, isHttps) }
    );
  }

  if (pathname === '/api/auth/login' && request.method === 'POST') {
    let payload: { email?: string; password?: string };
    try {
      payload = (await request.json()) as { email?: string; password?: string };
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }

    const email = normalizeEmail(payload.email ?? '');
    const password = payload.password ?? '';
    const clientKey = getClientKey(request);
    if (!checkRateLimit(`login:${clientKey}:${email}`, LOGIN_MAX_PER_WINDOW)) {
      return jsonResponse({ error: 'Too many login attempts. Please wait a minute and try again.' }, 429);
    }
    if (password.length > MAX_PASSWORD_LEN) {
      return jsonResponse({ error: 'Invalid email or password.' }, 401);
    }
    const account = await store.findAccountByEmail(email);

    if (!account || !account.passwordHash) {
      return jsonResponse({ error: 'Invalid email or password.' }, 401);
    }
    const ok = await verifyPassword(password, account.passwordHash);
    if (!ok) {
      return jsonResponse({ error: 'Invalid email or password.' }, 401);
    }
    const blockState = isAccountBlocked(account, Date.now());
    if (blockState.blocked) {
      return jsonResponse({ error: blockState.reason ?? 'Account suspended.' }, 403);
    }

    const rawToken = generateToken(32);
    const tokenHash = await sha256Hex(rawToken);
    await store.createSession(tokenHash, account.id, Date.now() + SESSION_TTL_MS);

    return jsonResponse(
      { authenticated: true, user: toAuthUser(account), googleEnabled },
      200,
      { 'Set-Cookie': buildSessionCookie(rawToken, isHttps) }
    );
  }

  if (pathname === '/api/auth/logout' && request.method === 'POST') {
    const cookies = parseCookies(request.headers.get('cookie'));
    const rawToken = cookies[SESSION_COOKIE_NAME];
    if (rawToken) {
      const tokenHash = await sha256Hex(rawToken);
      const account = await store.getAccountBySessionHash(tokenHash, Date.now());
      await store.deleteSession(tokenHash);
      if (account) {
        // Trigger clean disconnect return-to-base for any active socket
        await store.disconnectUser(account.id);
      }
    }
    return jsonResponse(
      { authenticated: false, user: null, googleEnabled },
      200,
      { 'Set-Cookie': buildClearSessionCookie(isHttps) }
    );
  }

  if (pathname === '/api/auth/google' && request.method === 'GET') {
    if (!googleEnabled) {
      return jsonResponse(
        {
          error:
            'Google Sign-In is not configured on this server yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.',
        },
        503
      );
    }
    const state = generateToken(16);
    const redirectUri = `${origin}/api/auth/google/callback`;
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID!);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('prompt', 'select_account');

    return new Response(null, {
      status: 302,
      headers: {
        Location: authUrl.toString(),
        'Set-Cookie': buildOAuthStateCookie(state, isHttps),
      },
    });
  }

  if (pathname === '/api/auth/google/callback' && request.method === 'GET') {
    if (!googleEnabled) {
      return Response.redirect(`${origin}/?authError=google_not_configured`, 302);
    }
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const cookies = parseCookies(request.headers.get('cookie'));
    const expectedState = cookies[OAUTH_STATE_COOKIE_NAME];

    if (!code || !state || !expectedState || state !== expectedState) {
      return Response.redirect(`${origin}/?authError=invalid_oauth_state`, 302);
    }

    const redirectUri = `${origin}/api/auth/google/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID!,
        client_secret: env.GOOGLE_CLIENT_SECRET!,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString(),
    });

    if (!tokenRes.ok) {
      return Response.redirect(`${origin}/?authError=google_token_failed`, 302);
    }

    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      return Response.redirect(`${origin}/?authError=google_token_missing`, 302);
    }

    const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!profileRes.ok) {
      return Response.redirect(`${origin}/?authError=google_profile_failed`, 302);
    }

    const profile = (await profileRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      given_name?: string;
      name?: string;
    };

    if (!profile.email || profile.email_verified === false) {
      return Response.redirect(`${origin}/?authError=google_email_unverified`, 302);
    }

    const email = normalizeEmail(profile.email);
    const googleSub = profile.sub ?? null;
    let promotedFromGuest = false;
    let account = googleSub ? await store.findAccountByGoogleSub(googleSub) : null;
    if (!account) {
      const existingByEmail = await store.findAccountByEmail(email);
      if (existingByEmail) {
        if (existingByEmail.authProvider === 'email' && existingByEmail.passwordHash && !existingByEmail.googleSub) {
          // Do not silently merge Google Sign-In into an unverified password account
          return Response.redirect(`${origin}/?authError=email_exists_use_password`, 302);
        }
        account = existingByEmail;
      } else {
        const callsign = sanitizeCallsign(profile.given_name || profile.name, email);
        const existingGuest = await getSessionAccountFromCookie(request.headers.get('cookie'), store);
        if (existingGuest && existingGuest.account.authProvider === 'guest') {
          account = await store.promoteGuestAccount(existingGuest.account.id, {
            email,
            callsign,
            passwordHash: null,
            googleSub,
            authProvider: 'google',
          });
          if (account) {
            promotedFromGuest = true;
            await store.deleteSession(existingGuest.tokenHash);
          }
        }
        if (!account) {
          account = await store.createAccount({
            email,
            callsign,
            passwordHash: null,
            googleSub,
            authProvider: 'google',
          });
        }
      }
    }

    if (isAccountBlocked(account, Date.now()).blocked) {
      return Response.redirect(`${origin}/?authError=account_suspended`, 302);
    }

    const rawToken = generateToken(32);
    const tokenHash = await sha256Hex(rawToken);
    await store.createSession(tokenHash, account.id, Date.now() + SESSION_TTL_MS);

    const redirectUrl = promotedFromGuest ? `${origin}/?upgraded=1` : `${origin}/`;
    const headers = new Headers({ Location: redirectUrl });
    headers.append('Set-Cookie', buildSessionCookie(rawToken, isHttps));
    headers.append('Set-Cookie', buildClearOAuthStateCookie(isHttps));
    return new Response(null, { status: 302, headers });
  }

  if (pathname === '/api/auth/loadout' && request.method === 'POST') {
    if (!isAllowedOrigin(request, env)) {
      return jsonResponse({ error: 'Forbidden origin' }, 403);
    }
    const found = await getSessionAccountFromCookie(request.headers.get('cookie'), store);
    if (!found) {
      return jsonResponse({ error: 'Authentication required' }, 401);
    }
    let body: { aircraftId?: unknown; skinId?: unknown };
    try {
      body = (await request.json()) as { aircraftId?: unknown; skinId?: unknown };
    } catch {
      return jsonResponse({ error: 'Invalid JSON payload' }, 400);
    }
    if (
      typeof body.aircraftId !== 'string' ||
      typeof body.skinId !== 'string' ||
      !isValidAircraftSkin(body.aircraftId, body.skinId)
    ) {
      return jsonResponse({ error: 'Invalid aircraft or skin selection' }, 400);
    }
    const updated = await store.updateAccountLoadout(
      found.account.id,
      body.aircraftId,
      body.skinId
    );
    if (!updated) {
      return jsonResponse({ error: 'Unable to update aircraft loadout' }, 400);
    }
    return jsonResponse({ ok: true, user: toAuthUser(updated) });
  }

  return jsonResponse({ error: 'Not found' }, 404);
}
