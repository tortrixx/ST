import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from './env';
import { isRequestHttps } from './auth/crypto';
import {
  applyAssetSecurityHeaders,
  applySecurityHeaders,
  CSRF_BLOCKED,
  isDeclaredBodyTooLarge,
  PAYLOAD_TOO_LARGE,
  UNSUPPORTED_MEDIA_TYPE,
} from './http';
import { authRoutes } from './routes/auth';
import { backupRoutes } from './routes/backup';
import { channelRoutes } from './routes/channels';
import { dashboardRoutes } from './routes/dashboard';
import { logRoutes } from './routes/logs';
import { settingsRoutes } from './routes/settings';
import { subscriptionRoutes } from './routes/subscriptions';
import { thirdPartyRoutes } from './routes/thirdparty';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isSameOrigin(originHeader: string, requestUrl: string): boolean {
  try {
    return new URL(originHeader).origin === new URL(requestUrl).origin;
  } catch {
    return false;
  }
}

function applyApiBoundaryGuards(c: Context<AppEnv>): Response | null {
  const method = c.req.method.toUpperCase();
  if (SAFE_METHODS.has(method)) return null;

  // CSRF: browsers send Origin on cross-origin unsafe requests. Missing Origin is allowed for
  // non-browser API clients (e.g. third-party Bearer integrations, curl, tests).
  const origin = c.req.header('origin');
  if (origin && !isSameOrigin(origin, c.req.url)) {
    applySecurityHeaders(c);
    return c.json(CSRF_BLOCKED, 403);
  }

  // CSRF: cross-origin HTML forms / sendBeacon can only send form/plain content types without a
  // CORS preflight. Requiring JSON content type when one is declared blocks those simple requests;
  // body-less unsafe requests (logout, acknowledge, DELETE, ...) are allowed without a header.
  const contentType = c.req.header('content-type');
  if (contentType && !/^application\/json(?:\s*;|$)/i.test(contentType.trim())) {
    applySecurityHeaders(c);
    return c.json(UNSUPPORTED_MEDIA_TYPE, 415);
  }
  return null;
}

export function createApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    console.error('Unhandled worker error:', err);
    applySecurityHeaders(c);
    // Never echo internal error messages (SQL/stack details) to clients; details are logged above.
    return c.json({ error: 'Internal Server Error', code: 'INTERNAL_ERROR' }, 500);
  });

  const api = new Hono<AppEnv>();

  // Security headers for every response (API responses additionally get Cache-Control: no-store).
  app.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('X-Content-Type-Options')) {
      c.header('X-Content-Type-Options', 'nosniff');
    }
    if (!c.res.headers.has('Referrer-Policy')) {
      c.header('Referrer-Policy', 'no-referrer');
    }
  });

  api.use('*', async (c, next) => {
    if (isDeclaredBodyTooLarge(c)) {
      applySecurityHeaders(c);
      return c.json(PAYLOAD_TOO_LARGE, 413);
    }
    const blocked = applyApiBoundaryGuards(c);
    if (blocked) return blocked;
    await next();
    applySecurityHeaders(c);
  });

  api.get('/health', (c) => c.json({ ok: true }));
  api.route('/auth', authRoutes);
  api.route('/subscriptions', subscriptionRoutes);
  api.route('/dashboard', dashboardRoutes);
  api.route('/settings', settingsRoutes);
  api.route('/channels', channelRoutes);
  api.route('/logs', logRoutes);
  api.route('/', backupRoutes);
  api.route('/', thirdPartyRoutes);

  api.notFound((c) => c.json({ error: 'API route not found', code: 'NOT_FOUND' }, 404));

  app.route('/api', api);

  app.all('*', async (c) => {
    if (c.env.ASSETS) {
      const res = await c.env.ASSETS.fetch(c.req.raw);
      const headers = new Headers(res.headers);
      applyAssetSecurityHeaders(headers, isRequestHttps(c.req.raw));
      // 204/304 responses must not carry a body; other statuses stream through unchanged.
      const body = res.status === 204 || res.status === 304 ? null : res.body;
      return new Response(body, { status: res.status, statusText: res.statusText, headers });
    }
    return c.notFound();
  });

  return app;
}

export const app = createApp();
