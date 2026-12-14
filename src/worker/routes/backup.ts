import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import { exportBackupData, restoreBackupData, type BackupPayload } from '../db/repositories';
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
  let body: {
    backup?: BackupPayload;
    mode?: unknown;
    allowEmpty?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON request body', code: 'BAD_REQUEST' }, 400);
  }

  const mode = body.mode === 'replace' ? 'replace' : body.mode === 'merge' ? 'merge' : null;
  if (!mode) {
    return c.json({ error: "mode must be 'merge' or 'replace'", code: 'VALIDATION_ERROR' }, 400);
  }
  if (!body.backup) {
    return c.json({ error: 'backup payload is required', code: 'VALIDATION_ERROR' }, 400);
  }

  try {
    const restored = await restoreBackupData(
      c.env.DB,
      body.backup,
      mode,
      Boolean(body.allowEmpty),
    );
    return c.json({ ok: true, mode, restored });
  } catch (err) {
    const code = err instanceof SsrfValidationError ? err.code : 'RESTORE_ERROR';
    return c.json({ error: err instanceof Error ? err.message : String(err), code }, 400);
  }
});
