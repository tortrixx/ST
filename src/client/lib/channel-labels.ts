import { t, type MessageKey } from '@/client/i18n';
import type { ChannelId } from '@/domain/types';

const CHANNEL_LABEL_KEYS: Record<ChannelId, MessageKey> = {
  telegram: 'channels.name.telegram',
  bark: 'channels.name.bark',
  notifyx: 'channels.name.notifyx',
  webhook: 'channels.name.webhook',
  wecom: 'channels.name.wecom',
  resend: 'channels.name.resend',
  gotify: 'channels.name.gotify',
  serverchan: 'channels.name.serverchan',
  pushplus: 'channels.name.pushplus',
  ntfy: 'channels.name.ntfy',
  wpush: 'channels.name.wpush',
};

/**
 * Localized display name for a notification channel, keyed by its stable id so
 * the UI stays in the active language even when the API returns English labels.
 * Unknown ids fall back to the API label and then the raw id.
 */
export function formatChannelLabel(id: ChannelId | string, fallback?: string): string {
  const key = CHANNEL_LABEL_KEYS[id as ChannelId];
  if (key) return t(key);
  return fallback?.trim() || id;
}
