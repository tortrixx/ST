import type { ChannelId } from '../../domain/types';

export const SECRET_MASK = '********';
export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
export const MAX_EXCERPT_LENGTH = 240;

export interface NotificationMessage {
  title: string;
  body: string;
  metadata?: Record<string, unknown>;
}

export interface ChannelSendResult {
  ok: boolean;
  status?: number;
  responseExcerpt?: string;
  error?: string;
}

export interface ChannelAdapter {
  readonly id: ChannelId;
  send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult>;
}

export interface ChannelMeta {
  id: ChannelId;
  label: string;
  nonSecretFields: readonly string[];
  secretFields: readonly string[];
  defaults: Record<string, unknown>;
  urlFields: readonly string[];
}

export const ALL_CHANNEL_IDS: readonly ChannelId[] = [
  'telegram',
  'bark',
  'notifyx',
  'webhook',
  'wecom',
  'resend',
  'gotify',
  'serverchan',
  'pushplus',
  'ntfy',
  'wpush',
] as const;

export const CHANNEL_META: Record<ChannelId, ChannelMeta> = {
  telegram: {
    id: 'telegram',
    label: 'Telegram Bot',
    nonSecretFields: ['chatId', 'topicId'],
    secretFields: ['botToken'],
    defaults: { chatId: '', topicId: '' },
    urlFields: [],
  },
  bark: {
    id: 'bark',
    label: 'Bark',
    nonSecretFields: ['serverUrl', 'isArchive'],
    secretFields: ['deviceKey'],
    defaults: { serverUrl: 'https://api.day.app', isArchive: false },
    urlFields: ['serverUrl'],
  },
  notifyx: {
    id: 'notifyx',
    label: 'NotifyX',
    nonSecretFields: [],
    secretFields: ['apiKey'],
    defaults: {},
    urlFields: [],
  },
  webhook: {
    id: 'webhook',
    label: 'Webhook',
    nonSecretFields: ['method', 'template'],
    secretFields: ['url', 'headersJson'],
    defaults: { method: 'POST', template: '' },
    urlFields: ['url'],
  },
  wecom: {
    id: 'wecom',
    label: 'WeCom Bot',
    nonSecretFields: ['msgType', 'atMobiles', 'atAll'],
    secretFields: ['webhookUrl'],
    defaults: { msgType: 'markdown', atMobiles: '', atAll: false },
    urlFields: ['webhookUrl'],
  },
  resend: {
    id: 'resend',
    label: 'Resend Email',
    nonSecretFields: ['fromEmail', 'fromName', 'toEmail'],
    secretFields: ['apiKey'],
    defaults: { fromEmail: '', fromName: 'SubsTracker', toEmail: '' },
    urlFields: [],
  },
  gotify: {
    id: 'gotify',
    label: 'Gotify',
    nonSecretFields: ['serverUrl'],
    secretFields: ['appToken'],
    defaults: { serverUrl: '' },
    urlFields: ['serverUrl'],
  },
  serverchan: {
    id: 'serverchan',
    label: 'ServerChan',
    nonSecretFields: [],
    secretFields: ['sendKey'],
    defaults: {},
    urlFields: [],
  },
  pushplus: {
    id: 'pushplus',
    label: 'PushPlus',
    nonSecretFields: ['topic', 'channel'],
    secretFields: ['token'],
    defaults: { topic: '', channel: 'wechat' },
    urlFields: [],
  },
  ntfy: {
    id: 'ntfy',
    label: 'ntfy',
    nonSecretFields: ['serverUrl', 'topic'],
    secretFields: ['token'],
    defaults: { serverUrl: 'https://ntfy.sh', topic: '' },
    urlFields: ['serverUrl'],
  },
  wpush: {
    id: 'wpush',
    label: 'WPush',
    nonSecretFields: ['channel', 'topicCode'],
    secretFields: ['apiKey'],
    defaults: { channel: 'wechat', topicCode: '' },
    urlFields: [],
  },
};

export function isChannelId(value: string): value is ChannelId {
  return (ALL_CHANNEL_IDS as readonly string[]).includes(value);
}

export function maskChannelConfig(
  id: ChannelId,
  rawConfig: Record<string, unknown>,
): { config: Record<string, unknown>; hasSecret: Record<string, boolean> } {
  const meta = CHANNEL_META[id];
  const config: Record<string, unknown> = { ...meta.defaults };
  const hasSecret: Record<string, boolean> = {};

  for (const field of meta.nonSecretFields) {
    if (rawConfig[field] !== undefined) {
      config[field] = rawConfig[field];
    }
  }

  for (const secretField of meta.secretFields) {
    const val = rawConfig[secretField];
    const isSet = typeof val === 'string' && val.trim().length > 0;
    hasSecret[secretField] = isSet;
    config[secretField] = isSet ? SECRET_MASK : '';
  }

  return { config, hasSecret };
}

export function stripChannelSecrets(
  id: ChannelId,
  rawConfig: Record<string, unknown>,
): Record<string, unknown> {
  const meta = CHANNEL_META[id];
  const result: Record<string, unknown> = { ...meta.defaults };
  for (const field of meta.nonSecretFields) {
    if (rawConfig[field] !== undefined) {
      result[field] = rawConfig[field];
    }
  }
  return result;
}

export function mergeChannelConfig(
  id: ChannelId,
  incoming: Record<string, unknown>,
  existing: Record<string, unknown>,
  clearSecrets: string[] = [],
): Record<string, unknown> {
  const meta = CHANNEL_META[id];
  const merged: Record<string, unknown> = { ...meta.defaults };
  const clearSet = new Set(clearSecrets);

  for (const field of meta.nonSecretFields) {
    if (incoming[field] !== undefined) {
      merged[field] = incoming[field];
    } else if (existing[field] !== undefined) {
      merged[field] = existing[field];
    }
  }

  for (const secretField of meta.secretFields) {
    if (clearSet.has(secretField)) {
      merged[secretField] = '';
      continue;
    }
    const incomingVal = incoming[secretField];
    if (typeof incomingVal === 'string') {
      const trimmed = incomingVal.trim();
      if (trimmed.length === 0 || trimmed === SECRET_MASK) {
        merged[secretField] = typeof existing[secretField] === 'string' ? existing[secretField] : '';
      } else {
        merged[secretField] = trimmed;
      }
    } else {
      merged[secretField] = typeof existing[secretField] === 'string' ? existing[secretField] : '';
    }
  }

  return merged;
}

export function collectConfigSecrets(
  id: ChannelId,
  rawConfig: Record<string, unknown>,
): string[] {
  const meta = CHANNEL_META[id];
  const secrets: string[] = [];
  for (const field of meta.secretFields) {
    const val = rawConfig[field];
    if (typeof val === 'string' && val.trim().length > 0) {
      secrets.push(val.trim());
    }
  }
  return secrets;
}

export function redactSecrets(input: string, secrets: readonly string[]): string {
  if (!input) return '';
  let out = input;

  const variants = new Set<string>();
  for (const rawSecret of secrets) {
    const secret = rawSecret.trim();
    if (secret.length < 4) continue;
    variants.add(secret);

    const encoded = encodeURIComponent(secret);
    if (encoded.length >= 4) {
      variants.add(encoded);
    }

    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    if (jsonEscaped.length >= 4) {
      variants.add(jsonEscaped);
    }
  }

  // Replace longest variants first so shorter substrings/prefixes cannot break longer redactions.
  const ordered = Array.from(variants).sort((a, b) => b.length - a.length);
  for (const variant of ordered) {
    out = out.split(variant).join('[REDACTED]');
  }

  // Defensive pattern scrubbing for common credential formats in URLs/headers
  out = out.replace(/bot\d{5,}:[A-Za-z0-9_-]{15,}/g, 'bot[REDACTED]');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]');
  out = out.replace(/([?&](?:token|key|apiKey|apikey|sendkey|secret)=)[^&\s]+/gi, '$1[REDACTED]');

  return out;
}

export function truncateExcerpt(text: string, maxLen = MAX_EXCERPT_LENGTH): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 3)}...`;
}

export async function fetchWithTimeout(
  url: string | URL,
  init: RequestInit,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<Response> {
  return fetch(url.toString(), {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function readResponseExcerpt(res: Response, secrets: readonly string[]): Promise<string> {
  try {
    const text = await res.text();
    return truncateExcerpt(redactSecrets(text, secrets));
  } catch {
    return '';
  }
}

export function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
