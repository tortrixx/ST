import { Hono } from 'hono';
import { SUPPORTED_CURRENCIES, isValidTimezone } from '../../domain/index';
import type { AppEnv } from '../env';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  constantTimeEqual,
  generateRandomHex,
  hashPassword,
  isRequestHttps,
  signJwt,
  verifyPassword,
} from '../auth/crypto';
import { ensureBootstrapFromEnv, getAuthenticatedUsername } from '../auth/middleware';
import { DEFAULT_CURRENCY, DEFAULT_TIMEZONE, completeAtomicSetup, getRawSettingsMap } from '../db/repositories';

export const authRoutes = new Hono<AppEnv>();

authRoutes.get('/session', async (c) => {
  await ensureBootstrapFromEnv(c.env);
  const map = await getRawSettingsMap(c.env.DB);
  const setupRequired = map.get('setup_completed') !== 'true';
  if (setupRequired) {
    return c.json({ authenticated: false, setupRequired: true });
  }
  const username = await getAuthenticatedUsername(c);
  if (!username) {
    return c.json({ authenticated: false, setupRequired: false });
  }
  return c.json({ authenticated: true, setupRequired: false, username });
});

authRoutes.post('/setup', async (c) => {
  await ensureBootstrapFromEnv(c.env);
  let body: {
    username?: string;
    password?: string;
    timezone?: string;
    digestHour?: number | null;
    defaultCurrency?: string;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON request body', code: 'BAD_REQUEST' }, 400);
  }

  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || username.length > 64) {
    return c.json({ error: 'Username is required (max 64 chars)', code: 'VALIDATION_ERROR' }, 400);
  }
  if (password.length < 6 || password.length > 256) {
    return c.json({ error: 'Password must be between 6 and 256 characters', code: 'VALIDATION_ERROR' }, 400);
  }

  const timezone = typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone.trim() : DEFAULT_TIMEZONE;
  if (!isValidTimezone(timezone)) {
    return c.json({ error: `Invalid timezone: ${timezone}`, code: 'VALIDATION_ERROR' }, 400);
  }

  let digestHour: number | null = 9;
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
    digestHour = body.digestHour;
  }

  const defaultCurrency =
    typeof body.defaultCurrency === 'string' && body.defaultCurrency.trim()
      ? body.defaultCurrency.trim().toUpperCase()
      : DEFAULT_CURRENCY;
  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(defaultCurrency)) {
    return c.json({ error: `Unsupported currency: ${defaultCurrency}`, code: 'VALIDATION_ERROR' }, 400);
  }

  const nowIso = new Date().toISOString();
  const passwordHash = await hashPassword(password);
  const jwtSecret = generateRandomHex(32);

  const created = await completeAtomicSetup(c.env.DB, {
    username,
    passwordHash,
    jwtSecret,
    timezone,
    digestHour,
    defaultCurrency,
    nowIso,
  });

  if (!created) {
    return c.json({ error: 'Setup has already been completed', code: 'ALREADY_SETUP' }, 409);
  }

  const token = await signJwt(username, jwtSecret);
  c.header('Set-Cookie', buildSessionCookie(token, isRequestHttps(c.req.raw)));
  return c.json({ ok: true, username }, 201);
});

authRoutes.post('/login', async (c) => {
  await ensureBootstrapFromEnv(c.env);
  let body: { username?: string; password?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON request body', code: 'BAD_REQUEST' }, 400);
  }

  const map = await getRawSettingsMap(c.env.DB);
  if (map.get('setup_completed') !== 'true') {
    return c.json({ error: 'Initial setup required before login', code: 'SETUP_REQUIRED' }, 409);
  }

  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const storedUsername = map.get('admin_username') ?? '';
  const storedHash = map.get('admin_password_hash') ?? '';
  const jwtSecret = map.get('jwt_secret') ?? '';

  if (!username || !password || !storedUsername || !storedHash || !jwtSecret) {
    return c.json({ error: 'Invalid username or password', code: 'INVALID_CREDENTIALS' }, 401);
  }

  const usernameOk = constantTimeEqual(username, storedUsername);
  const passwordOk = await verifyPassword(password, storedHash);
  if (!usernameOk || !passwordOk) {
    return c.json({ error: 'Invalid username or password', code: 'INVALID_CREDENTIALS' }, 401);
  }

  const token = await signJwt(storedUsername, jwtSecret);
  c.header('Set-Cookie', buildSessionCookie(token, isRequestHttps(c.req.raw)));
  return c.json({ ok: true, username: storedUsername });
});

authRoutes.post('/logout', (c) => {
  c.header('Set-Cookie', buildClearSessionCookie(isRequestHttps(c.req.raw)));
  return c.json({ ok: true });
});
