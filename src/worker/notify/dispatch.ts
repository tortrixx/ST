import type { ChannelId } from '../../domain/types';
import {
  collectConfigSecrets,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from './channel';
import { barkAdapter } from './channels/bark';
import { gotifyAdapter } from './channels/gotify';
import { notifyxAdapter } from './channels/notifyx';
import { ntfyAdapter } from './channels/ntfy';
import { pushplusAdapter } from './channels/pushplus';
import { resendAdapter } from './channels/resend';
import { serverchanAdapter } from './channels/serverchan';
import { telegramAdapter } from './channels/telegram';
import { webhookAdapter } from './channels/webhook';
import { wecomAdapter } from './channels/wecom';
import { wpushAdapter } from './channels/wpush';

const ADAPTERS: Record<ChannelId, ChannelAdapter> = {
  telegram: telegramAdapter,
  bark: barkAdapter,
  notifyx: notifyxAdapter,
  webhook: webhookAdapter,
  wecom: wecomAdapter,
  resend: resendAdapter,
  gotify: gotifyAdapter,
  serverchan: serverchanAdapter,
  pushplus: pushplusAdapter,
  ntfy: ntfyAdapter,
  wpush: wpushAdapter,
};

export interface StoredChannelConfig {
  id: ChannelId;
  enabled: boolean;
  config: Record<string, unknown>;
  updatedAt: string | null;
}

export interface DispatchItemResult {
  channelId: ChannelId;
  status: 'sent' | 'failed';
  error?: string;
  responseExcerpt?: string;
}

export function getChannelAdapter(id: ChannelId): ChannelAdapter {
  return ADAPTERS[id];
}

export async function dispatchToChannel(
  channel: StoredChannelConfig,
  message: NotificationMessage,
): Promise<DispatchItemResult> {
  const adapter = ADAPTERS[channel.id];
  const secrets = collectConfigSecrets(channel.id, channel.config);

  let rawResult: ChannelSendResult;
  try {
    rawResult = await adapter.send(channel.config, message);
  } catch (err) {
    rawResult = {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (rawResult.ok) {
    return {
      channelId: channel.id,
      status: 'sent',
      responseExcerpt: rawResult.responseExcerpt
        ? redactSecrets(rawResult.responseExcerpt, secrets)
        : undefined,
    };
  }

  return {
    channelId: channel.id,
    status: 'failed',
    error: redactSecrets(rawResult.error ?? 'Unknown delivery error', secrets),
    responseExcerpt: rawResult.responseExcerpt
      ? redactSecrets(rawResult.responseExcerpt, secrets)
      : undefined,
  };
}

export async function dispatchNotification(
  channels: StoredChannelConfig[],
  message: NotificationMessage,
  filterChannelIds?: ChannelId[],
): Promise<DispatchItemResult[]> {
  // An explicitly provided filter (including an empty array) restricts delivery to exactly those
  // channels; an empty array therefore means "send to none". `undefined` means "all enabled".
  const filterSet = filterChannelIds ? new Set(filterChannelIds) : null;
  const targets = channels.filter((ch) => {
    if (!ch.enabled) return false;
    if (filterSet && !filterSet.has(ch.id)) return false;
    return true;
  });

  if (targets.length === 0) {
    return [];
  }

  return Promise.all(targets.map((ch) => dispatchToChannel(ch, message)));
}
