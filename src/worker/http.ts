import type { Context } from 'hono';
import type { AppEnv } from './env';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type JsonObjectParseResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; error: string };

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
    raw = await c.req.text();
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

export function applySecurityHeaders(c: Context<AppEnv>): void {
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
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
