import { Hono } from 'hono';
import type { ChannelId } from '../../domain/types';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import { getChannel, listChannels, upsertChannel, type ChannelRow } from '../db/repositories';
import {
  CHANNEL_META,
  isChannelId,
  maskChannelConfig,
  mergeChannelConfig,
} from '../notify/channel';
import { dispatchToChannel } from '../notify/dispatch';
import { validateExternalUrl } from '../notify/ssrf';

export interface ChannelDto {
  id: ChannelId;
  label: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secretFields: readonly string[];
  hasSecret: Record<string, boolean>;
  updatedAt: string | null;
}

function toChannelDto(row: ChannelRow): ChannelDto {
  const meta = CHANNEL_META[row.id];
  const { config, hasSecret } = maskChannelConfig(row.id, row.config);
  return {
    id: row.id,
    label: meta.label,
    enabled: row.enabled,
    config,
    secretFields: meta.secretFields,
    hasSecret,
    updatedAt: row.updatedAt,
  };
}

export const channelRoutes = new Hono<AppEnv>();
channelRoutes.use('*', requireAuth);

channelRoutes.get('/', async (c) => {
  const rows = await listChannels(c.env.DB);
  return c.json({ items: rows.map(toChannelDto) });
});

channelRoutes.put('/:id', async (c) => {
  const rawId = c.req.param('id');
  if (!isChannelId(rawId)) {
    return c.json({ error: `Unknown notification channel: ${rawId}`, code: 'NOT_FOUND' }, 404);
  }

  let body: {
    enabled?: unknown;
    config?: unknown;
    clearSecrets?: unknown;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON request body', code: 'BAD_REQUEST' }, 400);
  }

  const existing = await getChannel(c.env.DB, rawId);
  const enabled = body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled;
  const incomingConfig =
    body.config && typeof body.config === 'object' && !Array.isArray(body.config)
      ? (body.config as Record<string, unknown>)
      : {};
  const clearSecrets = Array.isArray(body.clearSecrets)
    ? body.clearSecrets.filter((s): s is string => typeof s === 'string')
    : [];

  const mergedConfig = mergeChannelConfig(rawId, incomingConfig, existing.config, clearSecrets);

  // Validate SSRF constraints for any URL fields that have a non-empty value
  const meta = CHANNEL_META[rawId];
  for (const urlField of meta.urlFields) {
    const val = mergedConfig[urlField];
    if (typeof val === 'string' && val.trim().length > 0) {
      try {
        validateExternalUrl(val, urlField);
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : String(err), code: 'SSRF_BLOCKED' },
          400,
        );
      }
    }
  }

  const nowIso = new Date().toISOString();
  const saved = await upsertChannel(c.env.DB, rawId, enabled, mergedConfig, nowIso);
  return c.json({ channel: toChannelDto(saved) });
});

channelRoutes.post('/:id/test', async (c) => {
  const rawId = c.req.param('id');
  if (!isChannelId(rawId)) {
    return c.json({ error: `Unknown notification channel: ${rawId}`, code: 'NOT_FOUND' }, 404);
  }

  const existing = await getChannel(c.env.DB, rawId);
  let testConfig = existing.config;

  const rawText = await c.req.text();
  if (rawText.trim()) {
    try {
      const body = JSON.parse(rawText) as { config?: Record<string, unknown>; clearSecrets?: string[] };
      if (body.config && typeof body.config === 'object' && !Array.isArray(body.config)) {
        testConfig = mergeChannelConfig(
          rawId,
          body.config,
          existing.config,
          Array.isArray(body.clearSecrets) ? body.clearSecrets : [],
        );
      }
    } catch {
      return c.json({ error: 'Invalid JSON request body', code: 'BAD_REQUEST' }, 400);
    }
  }

  const result = await dispatchToChannel(
    {
      id: rawId,
      enabled: true,
      config: testConfig,
      updatedAt: existing.updatedAt,
    },
    {
      title: '[SubsTracker] Test Notification',
      body: `Test notification from SubsTracker channel "${CHANNEL_META[rawId].label}" at ${new Date().toISOString()}.`,
      metadata: { type: 'channel_test', channelId: rawId },
    },
  );

  return c.json({
    ok: result.status === 'sent',
    channelId: result.channelId,
    error: result.error,
    responseExcerpt: result.responseExcerpt,
  });
});
