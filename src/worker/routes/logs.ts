import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import { listDeliveryLogs, listSchedulerRuns } from '../db/repositories';

export const logRoutes = new Hono<AppEnv>();
logRoutes.use('*', requireAuth);

logRoutes.get('/deliveries', async (c) => {
  const limitRaw = c.req.query('limit');
  const before = c.req.query('before') ?? null;
  const limit = limitRaw ? Number(limitRaw) : 30;
  if (!Number.isFinite(limit) || limit < 1) {
    return c.json({ error: 'limit must be a positive integer', code: 'VALIDATION_ERROR' }, 400);
  }
  const result = await listDeliveryLogs(c.env.DB, { limit: Math.floor(limit), before });
  return c.json(result);
});

logRoutes.get('/scheduler', async (c) => {
  const limitRaw = c.req.query('limit');
  const before = c.req.query('before') ?? null;
  const limit = limitRaw ? Number(limitRaw) : 30;
  if (!Number.isFinite(limit) || limit < 1) {
    return c.json({ error: 'limit must be a positive integer', code: 'VALIDATION_ERROR' }, 400);
  }
  const result = await listSchedulerRuns(c.env.DB, { limit: Math.floor(limit), before });
  return c.json(result);
});
