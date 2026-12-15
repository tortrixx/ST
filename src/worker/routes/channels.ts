import { Hono } from 'hono';
import type { ChannelId } from '../../domain/types';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import { getAppSettings, getChannel, listChannels, upsertChannel, type ChannelRow } from '../db/repositories';
import {
  CHANNEL_META,
  booleanConfigFields,
  isChannelId,
  maskChannelConfig,
  mergeChannelConfig,
  validateChannelConfig,
} from '../notify/channel';
import { dispatchToChannel } from '../notify/dispatch';
import { buildResendTestMessage } from '../notify/email-template';
import { validateExternalUrlAsync } from '../notify/ssrf';
import { isPlainObject, jsonBodyError, readJsonObject } from '../http';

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

  const parsed = await readJsonObject(c);
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body;

  const existing = await getChannel(c.env.DB, rawId);
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    return c.json({ error: 'enabled must be a boolean', code: 'VALIDATION_ERROR' }, 400);
  }
  const enabled = body.enabled !== undefined ? body.enabled : existing.enabled;

  if (body.config !== undefined && !isPlainObject(body.config)) {
    return c.json({ error: 'config must be an object', code: 'VALIDATION_ERROR' }, 400);
  }
  const incomingConfig: Record<string, unknown> = isPlainObject(body.config) ? body.config : {};

  let clearSecrets: string[] = [];
  if (body.clearSecrets !== undefined) {
    if (!Array.isArray(body.clearSecrets) || body.clearSecrets.some((s) => typeof s !== 'string')) {
      return c.json(
        { error: 'clearSecrets must be an array of secret field names', code: 'VALIDATION_ERROR' },
        400,
      );
    }
    clearSecrets = body.clearSecrets as string[];
  }

  const mergedConfig = mergeChannelConfig(rawId, incomingConfig, existing.config, clearSecrets);
  for (const field of booleanConfigFields(rawId)) {
    if (mergedConfig[field] !== undefined && typeof mergedConfig[field] !== 'boolean') {
      return c.json({ error: `${field} must be a boolean`, code: 'VALIDATION_ERROR' }, 400);
    }
  }
  // Only enabled configs need to be deliverable. Keeping disabled drafts (including legacy
  // autofilled values) saveable lets users disable or repair a broken channel instead of being
  // blocked by validation on every PUT.
  if (enabled) {
    const configError = validateChannelConfig(rawId, mergedConfig);
    if (configError) {
      return c.json({ error: configError, code: 'VALIDATION_ERROR' }, 400);
    }
  }

  // Validate SSRF constraints (including DNS-over-HTTPS answers) for any non-empty URL fields
  const meta = CHANNEL_META[rawId];
  for (const urlField of meta.urlFields) {
    const val = mergedConfig[urlField];
    if (typeof val === 'string' && val.trim().length > 0) {
      try {
        await validateExternalUrlAsync(val, urlField);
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

  const parsed = await readJsonObject(c, { allowEmpty: true });
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body;
  if (body.config !== undefined && !isPlainObject(body.config)) {
    return c.json({ error: 'config must be an object', code: 'VALIDATION_ERROR' }, 400);
  }
  let clearSecrets: string[] = [];
  if (body.clearSecrets !== undefined) {
    if (!Array.isArray(body.clearSecrets) || body.clearSecrets.some((s) => typeof s !== 'string')) {
      return c.json(
        { error: 'clearSecrets must be an array of secret field names', code: 'VALIDATION_ERROR' },
        400,
      );
    }
    clearSecrets = body.clearSecrets as string[];
  }
  if (isPlainObject(body.config)) {
    testConfig = mergeChannelConfig(rawId, body.config, existing.config, clearSecrets);
  }
  for (const field of booleanConfigFields(rawId)) {
    if (testConfig[field] !== undefined && typeof testConfig[field] !== 'boolean') {
      return c.json({ error: `${field} must be a boolean`, code: 'VALIDATION_ERROR' }, 400);
    }
  }
  const configError = validateChannelConfig(rawId, testConfig);
  if (configError) {
    return c.json({ error: configError, code: 'VALIDATION_ERROR' }, 400);
  }

  const testMessage =
    rawId === 'resend'
      ? buildResendTestMessage(new Date(), (await getAppSettings(c.env.DB)).timezone)
      : {
          title: '[SubsTracker] Test Notification',
          body: `Test notification from SubsTracker channel "${CHANNEL_META[rawId].label}" at ${new Date().toISOString()}.`,
          metadata: { type: 'channel_test', channelId: rawId },
        };

  const result = await dispatchToChannel(
    {
      id: rawId,
      enabled: true,
      config: testConfig,
      updatedAt: existing.updatedAt,
    },
    testMessage,
  );

  return c.json({
    ok: result.status === 'sent',
    channelId: result.channelId,
    error: result.error,
    responseExcerpt: result.responseExcerpt,
  });
});
