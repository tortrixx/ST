import { Hono } from 'hono';
import type { AppEnv } from './env';
import { authRoutes } from './routes/auth';
import { backupRoutes } from './routes/backup';
import { channelRoutes } from './routes/channels';
import { dashboardRoutes } from './routes/dashboard';
import { logRoutes } from './routes/logs';
import { settingsRoutes } from './routes/settings';
import { subscriptionRoutes } from './routes/subscriptions';
import { thirdPartyRoutes } from './routes/thirdparty';

export function createApp(): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.onError((err, c) => {
    console.error('Unhandled worker error:', err);
    return c.json(
      {
        error: err instanceof Error ? err.message : 'Internal Server Error',
        code: 'INTERNAL_ERROR',
      },
      500,
    );
  });

  const api = new Hono<AppEnv>();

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

  app.all('*', (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.notFound();
  });

  return app;
}

export const app = createApp();
