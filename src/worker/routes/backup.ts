import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import { exportBackupData, restoreBackupData, type BackupPayload } from '../db/repositories';
import { readJsonObject } from '../http';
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
  if (!parsed.ok) {
    return c.json({ error: parsed.error, code: 'BAD_REQUEST' }, 400);
  }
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
    const code = err instanceof SsrfValidationError ? err.code : 'RESTORE_ERROR';
    return c.json({ error: err instanceof Error ? err.message : String(err), code }, 400);
  }
});
