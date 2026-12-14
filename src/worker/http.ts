import type { Context } from 'hono';
import type { AppEnv } from './env';

/** Largest JSON request body accepted (10 MiB); restore backups are normally far smaller. */
export const MAX_JSON_BODY_BYTES = 10 * 1024 * 1024;
/** Caps for third-party `/api/notify` payloads (prevents outbound amplification/DoS). */
export const MAX_NOTIFY_TITLE_LENGTH = 200;
export const MAX_NOTIFY_MESSAGE_LENGTH = 4000;
export const MAX_NOTIFY_CHANNEL_IDS = 32;

/** Content-Security-Policy for the SPA document & static assets. Scripts are all external (`/assets/*`, `/theme-init.js`); inline styles are required by React style props and the canvas chart/veil components. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type JsonObjectParseResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: string; tooLarge?: true };

/**
 * Parses a request body as a JSON object. Rejects invalid JSON and JSON non-objects (null, arrays,
 * strings, numbers, booleans) instead of letting property access throw a 500.
 * With `allowEmpty: true`, a blank body parses as `{}`.
 */
export async function readJsonObject(
  c: Context<AppEnv>,
  options: { allowEmpty?: boolean } = {},
): Promise<JsonObjectParseResult> {
  let raw: string;
  try {
    // Read the body stream and enforce a byte budget while reading, so chunked requests (no
    // Content-Length) and multi-byte UTF-8 bodies cannot bypass the 10 MB limit or buffer unbounded.
    const stream = c.req.raw.body;
    if (!stream) {
      raw = '';
    } else {
      const reader = stream.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > MAX_JSON_BODY_BYTES) {
            await reader.cancel().catch(() => {});
            return { ok: false, tooLarge: true, error: 'Request body is too large (max 10 MB)' };
          }
          chunks.push(value);
        }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      raw = new TextDecoder().decode(merged);
    }
  } catch {
    return { ok: false, error: 'Invalid JSON request body' };
  }
  if (raw.trim() === '') {
    if (options.allowEmpty) return { ok: true, body: {} };
    return { ok: false, error: 'Invalid JSON request body' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'Invalid JSON request body' };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  return { ok: true, body: parsed };
}

export function getClientIp(c: Context<AppEnv>): string {
  const cfIp = c.req.header('cf-connecting-ip')?.trim();
  if (cfIp && cfIp.length > 0) return cfIp;
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded && forwarded.length > 0 ? forwarded : 'unknown';
}

/** Fast reject for oversized declared bodies before any route reads/parses them. */
export function isDeclaredBodyTooLarge(c: Context<AppEnv>): boolean {
  const raw = c.req.header('content-length');
  if (!raw) return false;
  const length = Number(raw);
  return Number.isFinite(length) && length > MAX_JSON_BODY_BYTES;
}

export function applySecurityHeaders(c: Context<AppEnv>): void {
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'DENY');
  c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
}

/**
 * Security headers for SPA/static asset responses (HTML, JS, CSS, images). `isHttps` gates HSTS;
 * CSP plus X-Frame-Options block clickjacking and external script injection.
 */
export function applyAssetSecurityHeaders(headers: Headers, isHttps: boolean): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  if (isHttps) {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

export const UNSUPPORTED_MEDIA_TYPE = {
  error: 'Content-Type must be application/json',
  code: 'UNSUPPORTED_MEDIA_TYPE',
} as const;

export const CSRF_BLOCKED = {
  error: 'Cross-origin request blocked',
  code: 'CSRF_BLOCKED',
} as const;

export const BAD_JSON_REQUEST = {
  error: 'Invalid JSON request body',
  code: 'BAD_REQUEST',
} as const;

export const PAYLOAD_TOO_LARGE = {
  error: 'Request body is too large (max 10 MB)',
  code: 'PAYLOAD_TOO_LARGE',
} as const;

/** Converts a failed JSON body parse into the shared 413/400 response. */
export function jsonBodyError(c: Context<AppEnv>, parsed: { error: string; tooLarge?: true }): Response {
  applySecurityHeaders(c);
  if (parsed.tooLarge) return c.json(PAYLOAD_TOO_LARGE, 413);
  return c.json({ error: parsed.error, code: 'BAD_REQUEST' }, 400);
}
