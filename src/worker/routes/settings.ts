import { Hono } from 'hono';
import { SUPPORTED_CURRENCIES, isValidTimezone } from '../../domain/index';
import type { AppEnv } from '../env';
import {
  buildSessionCookie,
  generateRandomHex,
  generateRandomToken,
  hashPassword,
  isRequestHttps,
  sha256Hex,
  signJwt,
  verifyPassword,
} from '../auth/crypto';
import { requireAuth } from '../auth/middleware';
import { getAppSettings, getRawSettingsMap, upsertSettings } from '../db/repositories';

export const settingsRoutes = new Hono<AppEnv>();
settingsRoutes.use('*', requireAuth);

settingsRoutes.get('/', async (c) => {
  const settings = await getAppSettings(c.env.DB);
  return c.json(settings);
});

settingsRoutes.patch('/', async (c) => {
  let body: {
    adminUsername?: unknown;
    currentPassword?: unknown;
    newPassword?: unknown;
    timezone?: unknown;
    digestHour?: unknown;
    defaultCurrency?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON request body', code: 'BAD_REQUEST' }, 400);
  }

  const rawMap = await getRawSettingsMap(c.env.DB);
  const nowIso = new Date().toISOString();
  const updates: Array<[string, string]> = [];

  let nextUsername = rawMap.get('admin_username') ?? 'admin';
  if (body.adminUsername !== undefined) {
    if (typeof body.adminUsername !== 'string' || !body.adminUsername.trim() || body.adminUsername.trim().length > 64) {
      return c.json({ error: 'adminUsername must be 1..64 characters', code: 'VALIDATION_ERROR' }, 400);
    }
    nextUsername = body.adminUsername.trim();
    updates.push(['admin_username', nextUsername]);
  }

  if (body.timezone !== undefined) {
    if (typeof body.timezone !== 'string' || !isValidTimezone(body.timezone.trim())) {
      return c.json({ error: 'Invalid timezone', code: 'VALIDATION_ERROR' }, 400);
    }
    updates.push(['timezone', body.timezone.trim()]);
  }

  if (body.digestHour !== undefined) {
    if (
      body.digestHour !== null &&
      (typeof body.digestHour !== 'number' ||
        !Number.isInteger(body.digestHour) ||
        body.digestHour < 0 ||
        body.digestHour > 23)
    ) {
      return c.json({ error: 'digestHour must be null or an integer 0..23', code: 'VALIDATION_ERROR' }, 400);
    }
    updates.push(['digest_hour', body.digestHour === null ? 'null' : String(body.digestHour)]);
  }

  if (body.defaultCurrency !== undefined) {
    if (typeof body.defaultCurrency !== 'string') {
      return c.json({ error: 'Invalid defaultCurrency', code: 'VALIDATION_ERROR' }, 400);
    }
    const code = body.defaultCurrency.trim().toUpperCase();
    if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(code)) {
      return c.json({ error: `Unsupported currency: ${code}`, code: 'VALIDATION_ERROR' }, 400);
    }
    updates.push(['default_currency', code]);
  }

  let passwordChanged = false;
  let nextJwtSecret = rawMap.get('jwt_secret') ?? '';
  if (body.newPassword !== undefined && body.newPassword !== '') {
    if (typeof body.newPassword !== 'string' || body.newPassword.length < 6 || body.newPassword.length > 256) {
      return c.json({ error: 'newPassword must be between 6 and 256 characters', code: 'VALIDATION_ERROR' }, 400);
    }
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const storedHash = rawMap.get('admin_password_hash') ?? '';
    const ok = await verifyPassword(currentPassword, storedHash);
    if (!ok) {
      return c.json({ error: 'Current password is incorrect', code: 'INVALID_PASSWORD' }, 401);
    }

    const newHash = await hashPassword(body.newPassword);
    nextJwtSecret = generateRandomHex(32);
    updates.push(['admin_password_hash', newHash]);
    updates.push(['jwt_secret', nextJwtSecret]);
    passwordChanged = true;
  }

  if (updates.length > 0) {
    await upsertSettings(c.env.DB, updates, nowIso);
  }

  // Refresh session cookie whenever password (and jwt_secret) or username changed
  if ((passwordChanged || body.adminUsername !== undefined) && nextJwtSecret) {
    const token = await signJwt(nextUsername, nextJwtSecret);
    c.header('Set-Cookie', buildSessionCookie(token, isRequestHttps(c.req.raw)));
  }

  const settings = await getAppSettings(c.env.DB);
  return c.json({ settings, passwordChanged });
});

settingsRoutes.post('/third-party-token', async (c) => {
  const token = generateRandomToken(32);
  const hash = await sha256Hex(token);
  const nowIso = new Date().toISOString();

  await upsertSettings(c.env.DB, [['third_party_token_hash', hash]], nowIso);
  return c.json({ token, hasThirdPartyToken: true });
});
