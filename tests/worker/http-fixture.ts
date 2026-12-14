import { app } from '../../src/worker/app';
import type { Bindings } from '../../src/worker/env';

export function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0].trim();
}

export interface JsonResponse<T> {
  status: number;
  headers: Headers;
  body: T;
  text: string;
}

export async function jsonRequest<T = unknown>(
  env: Bindings,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string;
  } = {},
): Promise<JsonResponse<T>> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) headers.Cookie = options.cookie;
  let bodyStr: string | undefined = options.rawBody;
  if (options.body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
    bodyStr = JSON.stringify(options.body);
  }
  const res = await app.request(
    `http://localhost${path}`,
    {
      method: options.method ?? 'GET',
      headers,
      body: bodyStr,
    },
    env,
  );
  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: res.status, headers: res.headers, body: parsed as T, text };
}

export async function setupAdmin(
  env: Bindings,
  overrides: {
    username?: string;
    password?: string;
    timezone?: string;
    digestHour?: number | null;
    defaultCurrency?: string;
  } = {},
): Promise<{ cookie: string; username: string; password: string }> {
  const username = overrides.username ?? 'admin';
  const password = overrides.password ?? 'StrongPass!123';
  const res = await jsonRequest<{ ok: boolean; username: string }>(env, '/api/auth/setup', {
    method: 'POST',
    headers: { 'CF-Connecting-IP': '198.51.100.200' },
    body: {
      username,
      password,
      timezone: overrides.timezone ?? 'Asia/Shanghai',
      digestHour: overrides.digestHour !== undefined ? overrides.digestHour : 9,
      defaultCurrency: overrides.defaultCurrency ?? 'CNY',
    },
  });
  if (res.status !== 201) {
    throw new Error(`setup failed: ${res.status} ${res.text}`);
  }
  const cookie = extractCookiePair(res.headers.get('set-cookie'));
  return { cookie, username, password };
}
