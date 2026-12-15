import { Hono } from 'hono';
import { isValidTimezone } from '../../domain/index';
import type { ChannelId } from '../../domain/types';
import type { AppEnv } from '../env';
import { constantTimeEqual, sha256Hex } from '../auth/crypto';
import { ensureBootstrapFromEnv } from '../auth/middleware';
import { getRawSettingsMap, insertDeliveryLog, listChannels } from '../db/repositories';
import {
  MAX_NOTIFY_CHANNEL_IDS,
  MAX_NOTIFY_MESSAGE_LENGTH,
  MAX_NOTIFY_TITLE_LENGTH,
  getClientIp,
  jsonBodyError,
  readJsonObject,
} from '../http';
import { isChannelId } from '../notify/channel';
import { dispatchNotification } from '../notify/dispatch';
import { NOTIFY_RATE_LIMIT, checkRateLimit } from '../rate-limit';

export const thirdPartyRoutes = new Hono<AppEnv>();

thirdPartyRoutes.post('/notify', async (c) => {
  const rateLimit = checkRateLimit(`notify:${getClientIp(c)}`, NOTIFY_RATE_LIMIT);
  if (!rateLimit.allowed) {
    c.header('Retry-After', String(rateLimit.retryAfterSeconds));
    return c.json(
      { error: 'Too many notification requests. Please try again later.', code: 'RATE_LIMITED' },
      429,
    );
  }
  await ensureBootstrapFromEnv(c.env);

  // Only Authorization: Bearer <token> is accepted (no query/path token support).
  const authHeader = c.req.header('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return c.json({ error: 'Authorization: Bearer <token> header is required', code: 'UNAUTHORIZED' }, 401);
  }
  const providedToken = match[1].trim();
  if (!providedToken) {
    return c.json({ error: 'Bearer token must not be empty', code: 'UNAUTHORIZED' }, 401);
  }

  const settingsMap = await getRawSettingsMap(c.env.DB);
  const storedHash = settingsMap.get('third_party_token_hash') ?? '';
  if (!storedHash) {
    return c.json({ error: 'Third-party API token is not configured', code: 'UNAUTHORIZED' }, 401);
  }

  const providedHash = await sha256Hex(providedToken);
  if (!constantTimeEqual(providedHash, storedHash)) {
    return c.json({ error: 'Invalid third-party API token', code: 'UNAUTHORIZED' }, 401);
  }

  const parsed = await readJsonObject(c);
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body;

  const messageText = typeof body.message === 'string' ? body.message.trim() : '';
  if (!messageText) {
    return c.json({ error: 'message is required', code: 'VALIDATION_ERROR' }, 400);
  }
  if (messageText.length > MAX_NOTIFY_MESSAGE_LENGTH) {
    return c.json(
      {
        error: `message must be at most ${MAX_NOTIFY_MESSAGE_LENGTH} characters`,
        code: 'VALIDATION_ERROR',
      },
      400,
    );
  }
  const title =
    typeof body.title === 'string' && body.title.trim()
      ? body.title.trim()
      : 'SubsTracker Notification';
  if (title.length > MAX_NOTIFY_TITLE_LENGTH) {
    return c.json(
      {
        error: `title must be at most ${MAX_NOTIFY_TITLE_LENGTH} characters`,
        code: 'VALIDATION_ERROR',
      },
      400,
    );
  }

  let filterChannelIds: ChannelId[] | undefined;
  if (body.channelIds !== undefined) {
    if (!Array.isArray(body.channelIds)) {
      return c.json(
        { error: 'channelIds must be an array of notification channel ids', code: 'VALIDATION_ERROR' },
        400,
      );
    }
    if (body.channelIds.length > MAX_NOTIFY_CHANNEL_IDS) {
      return c.json(
        {
          error: `channelIds must contain at most ${MAX_NOTIFY_CHANNEL_IDS} ids`,
          code: 'VALIDATION_ERROR',
        },
        400,
      );
    }
    filterChannelIds = [];
    for (const id of body.channelIds) {
      if (typeof id !== 'string' || !isChannelId(id)) {
        return c.json({ error: `Invalid channelId: ${String(id)}`, code: 'VALIDATION_ERROR' }, 400);
      }
      filterChannelIds.push(id);
    }
  }

  const rawTimezone = settingsMap.get('timezone') ?? 'Asia/Shanghai';
  const timezone = isValidTimezone(rawTimezone) ? rawTimezone : 'Asia/Shanghai';
  const sentAt = new Date().toISOString();
  const channels = await listChannels(c.env.DB);
  const results = await dispatchNotification(
    channels,
    { title, body: messageText, metadata: { source: 'third_party_api', timezone, sentAt } },
    filterChannelIds,
  );

  const nowIso = new Date().toISOString();
  let sentCount = 0;
  let failedCount = 0;
  for (const res of results) {
    if (res.status === 'sent') sentCount += 1;
    else failedCount += 1;
    await insertDeliveryLog(c.env.DB, {
      id: crypto.randomUUID(),
      runId: null,
      subscriptionId: null,
      ruleKey: 'third_party_api',
      channelId: res.channelId,
      status: res.status,
      errorMessage: res.error ?? '',
      responseExcerpt: res.responseExcerpt ?? '',
      createdAt: nowIso,
    });
  }

  return c.json({
    ok: sentCount > 0,
    sentCount,
    failedCount,
    results,
  });
});
