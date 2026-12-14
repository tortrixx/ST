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
import {
  DEFAULT_CURRENCY,
  DEFAULT_TIMEZONE,
  completeAtomicSetup,
  getRawSettingsMap,
  isSetupComplete,
  upsertSettings,
} from '../db/repositories';
import { getClientIp, jsonBodyError, readJsonObject } from '../http';
import { LOGIN_RATE_LIMIT, SETUP_RATE_LIMIT, checkRateLimit } from '../rate-limit';

export const authRoutes = new Hono<AppEnv>();

authRoutes.get('/session', async (c) => {
  await ensureBootstrapFromEnv(c.env);
  const map = await getRawSettingsMap(c.env.DB);
  // `setup_completed` without an admin password hash counts as incomplete so it can be repaired.
  const setupRequired = !isSetupComplete(map);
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
  // Cheap state check first: never spend PBKDF2 work on an already-initialized workspace.
  const preSetupMap = await getRawSettingsMap(c.env.DB);
  if (isSetupComplete(preSetupMap)) {
    return c.json({ error: 'Setup has already been completed', code: 'ALREADY_SETUP' }, 409);
  }
  // Best-effort throttle for the pre-setup PBKDF2/DB path (20 attempts / 5 min / IP).
  const setupLimit = checkRateLimit(`setup:${getClientIp(c)}`, SETUP_RATE_LIMIT);
  if (!setupLimit.allowed) {
    c.header('Retry-After', String(setupLimit.retryAfterSeconds));
    return c.json(
      { error: 'Too many setup attempts. Please try again later.', code: 'RATE_LIMITED' },
      429,
    );
  }
  const parsed = await readJsonObject(c);
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body as {
    username?: unknown;
    password?: unknown;
    timezone?: unknown;
    digestHour?: unknown;
    defaultCurrency?: unknown;
  };

  const username = typeof body.username === 'string' ? body.username.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || username.length > 64) {
    return c.json({ error: 'Username is required (max 64 chars)', code: 'VALIDATION_ERROR' }, 400);
  }
  if (password.length < 8 || password.length > 256) {
    return c.json({ error: 'Password must be between 8 and 256 characters', code: 'VALIDATION_ERROR' }, 400);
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

  // Read back the stored credentials: when repairing a partial state that already had an
  // admin_username/jwt_secret, INSERT OR IGNORE keeps the pre-existing values, so the session must
  // be signed with the stored ones to be valid immediately.
  const postSetupMap = await getRawSettingsMap(c.env.DB);
  const storedUsername = postSetupMap.get('admin_username') || username;
  const storedJwtSecret = postSetupMap.get('jwt_secret') || jwtSecret;
  const token = await signJwt(storedUsername, storedJwtSecret);
  c.header('Set-Cookie', buildSessionCookie(token, isRequestHttps(c.req.raw)));
  return c.json({ ok: true, username: storedUsername }, 201);
});

authRoutes.post('/login', async (c) => {
  const rateLimit = checkRateLimit(`login:${getClientIp(c)}`, LOGIN_RATE_LIMIT);
  if (!rateLimit.allowed) {
    c.header('Retry-After', String(rateLimit.retryAfterSeconds));
    return c.json(
      { error: 'Too many login attempts. Please try again later.', code: 'RATE_LIMITED' },
      429,
    );
  }
  await ensureBootstrapFromEnv(c.env);
  const parsed = await readJsonObject(c);
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body as { username?: unknown; password?: unknown };

  const map = await getRawSettingsMap(c.env.DB);
  if (!isSetupComplete(map)) {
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

authRoutes.post('/logout', async (c) => {
  // Revoke all existing sessions by rotating jwt_secret, but ONLY when the caller presented a valid
  // session. Unauthenticated logout calls are safe no-ops (they must not revoke other sessions).
  const username = await getAuthenticatedUsername(c);
  if (username) {
    await upsertSettings(c.env.DB, [['jwt_secret', generateRandomHex(32)]], new Date().toISOString());
  }
  c.header('Set-Cookie', buildClearSessionCookie(isRequestHttps(c.req.raw)));
  return c.json({ ok: true });
});
