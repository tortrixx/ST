import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';
import { getRawSettingsMap, isSetupComplete, tryBootstrapAdmin } from '../db/repositories';
import {
  SESSION_COOKIE_NAME,
  generateRandomHex,
  hashPassword,
  parseCookieHeader,
  verifyJwt,
} from './crypto';

export async function ensureBootstrapFromEnv(
  env: AppEnv['Bindings'],
  nowIso = new Date().toISOString(),
): Promise<void> {
  const bootstrapPassword = env.BOOTSTRAP_ADMIN_PASSWORD?.trim();
  if (!bootstrapPassword) return;
  const usernameRaw = env.BOOTSTRAP_ADMIN_USERNAME?.trim() || 'admin';

  // Env bootstrap credentials must satisfy the same policy as the setup form (8–256 password,
  // 1–64 username). Misconfiguration is skipped (never logged with secret material), so the normal
  // setup page stays available instead of silently creating a weak admin.
  if (bootstrapPassword.length < 8 || bootstrapPassword.length > 256) {
    console.error('Bootstrap skipped: BOOTSTRAP_ADMIN_PASSWORD must be 8–256 characters');
    return;
  }
  if (usernameRaw.length > 64) {
    console.error('Bootstrap skipped: BOOTSTRAP_ADMIN_USERNAME must be at most 64 characters');
    return;
  }

  const map = await getRawSettingsMap(env.DB);
  // A `setup_completed` marker without an admin password hash is an incomplete/broken setup and
  // must still be bootstrappable. If a password hash already exists (even if the marker is missing),
  // the atomic batch below repairs the missing keys without overwriting the existing credentials.
  if (isSetupComplete(map)) {
    return;
  }

  const username = usernameRaw;
  const passwordHash = await hashPassword(bootstrapPassword);
  const jwtSecret = generateRandomHex(32);

  await tryBootstrapAdmin(env.DB, {
    username,
    passwordHash,
    jwtSecret,
    nowIso,
  });
}

export async function getAuthenticatedUsername(c: Context<AppEnv>): Promise<string | null> {
  const token = parseCookieHeader(c.req.header('cookie'), SESSION_COOKIE_NAME);
  if (!token) return null;

  const map = await getRawSettingsMap(c.env.DB);
  const jwtSecret = map.get('jwt_secret');
  const adminUsername = map.get('admin_username');
  if (!isSetupComplete(map) || !jwtSecret || !adminUsername) {
    return null;
  }

  const payload = await verifyJwt(token, jwtSecret);
  if (!payload || payload.sub !== adminUsername) {
    return null;
  }
  return payload.sub;
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  await ensureBootstrapFromEnv(c.env);
  const username = await getAuthenticatedUsername(c);
  if (!username) {
    return c.json({ error: 'Authentication required', code: 'UNAUTHORIZED' }, 401);
  }
  c.set('authUser', username);
  await next();
};
