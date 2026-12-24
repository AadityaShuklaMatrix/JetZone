export const ANTI_IFRAME_CSP = "frame-ancestors 'self'";

/**
 * Attaches anti-iframe clickjacking and MIME-sniffing protection headers
 * to Worker-served HTML/asset responses. Static assets served directly by
 * Cloudflare Assets also get identical headers via `public/_headers`.
 */
export function withSecurityHeaders(response: Response): Response {
  // WebSocket upgrade responses (101) carry a special webSocket property and must not be cloned.
  if (response.status === 101) {
    return response;
  }
  const headers = new Headers(response.headers);
  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', ANTI_IFRAME_CSP);
  }
  if (!headers.has('X-Frame-Options')) {
    headers.set('X-Frame-Options', 'SAMEORIGIN');
  }
  if (!headers.has('X-Content-Type-Options')) {
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  if (!headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
