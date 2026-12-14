import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import {
  BackupValidationError,
  exportBackupData,
  restoreBackupData,
  type BackupPayload,
} from '../db/repositories';
import { jsonBodyError, readJsonObject } from '../http';
import { SsrfValidationError } from '../notify/ssrf';

export const backupRoutes = new Hono<AppEnv>();
backupRoutes.use('/backup', requireAuth);
backupRoutes.use('/restore', requireAuth);

backupRoutes.get('/backup', async (c) => {
  const includeParam = c.req.query('includeChannelSecrets');
  const includeChannelSecrets = includeParam === '1' || includeParam === 'true';
  const payload = await exportBackupData(c.env.DB, includeChannelSecrets);
  return c.json(payload);
});

backupRoutes.post('/restore', async (c) => {
  const parsed = await readJsonObject(c);
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body;

  const mode = body.mode === 'replace' ? 'replace' : body.mode === 'merge' ? 'merge' : null;
  if (!mode) {
    return c.json({ error: "mode must be 'merge' or 'replace'", code: 'VALIDATION_ERROR' }, 400);
  }
  if (body.backup === undefined || body.backup === null) {
    return c.json({ error: 'backup payload is required', code: 'VALIDATION_ERROR' }, 400);
  }
  // BACKUP-02: only the literal boolean `true` may authorize an empty replace restore.
  if (body.allowEmpty !== undefined && typeof body.allowEmpty !== 'boolean') {
    return c.json({ error: 'allowEmpty must be a boolean', code: 'VALIDATION_ERROR' }, 400);
  }

  try {
    const restored = await restoreBackupData(
      c.env.DB,
      body.backup as BackupPayload,
      mode,
      body.allowEmpty === true,
    );
    return c.json({ ok: true, mode, restored });
  } catch (err) {
    // Only user-input/SSRF validation failures are 400s. Unexpected DB/internal failures are logged
    // server-side and returned as a generic 500 so SQL/schema details never reach the client.
    if (err instanceof SsrfValidationError) {
      return c.json({ error: err.message, code: err.code }, 400);
    }
    if (err instanceof BackupValidationError) {
      return c.json({ error: err.message, code: 'RESTORE_ERROR' }, 400);
    }
    console.error('Restore failed unexpectedly:', err);
    return c.json({ error: 'Restore failed due to an internal error', code: 'INTERNAL_ERROR' }, 500);
  }
});
