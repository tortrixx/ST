import type { ChannelId } from '../../domain/types';
import { safeFetchWithRedirects } from './ssrf';

export const SECRET_MASK = '********';
export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
export const MAX_EXCERPT_LENGTH = 240;
export const MAX_RESPONSE_EXCERPT_BYTES = 16 * 1024;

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

const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

function isValidEmail(value: string): boolean {
  const email = value.trim();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return false;
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!local || local.length > 64 || !domain || domain.length > 253) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  return labels.every(
    (label) =>
      label.length <= 63 &&
      /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
  );
}

/**
 * Validate the plain field values a channel needs before we try to send (and before saving them).
 * Resend's from/to fields must be single email addresses; an autofilled account username such as
 * "admin" used to be saved and surfaced only as an opaque upstream HTTP error later.
 */
export function validateChannelConfig(id: ChannelId, config: Record<string, unknown>): string | null {
  if (id === 'resend') {
    for (const field of ['fromEmail', 'toEmail']) {
      const val = config[field];
      // Incomplete configs (missing/blank addresses) are allowed to be saved as drafts; the
      // adapter reports the missing required fields when a test/send is attempted.
      if (val === undefined || val === null || (typeof val === 'string' && val.trim() === '')) continue;
      if (typeof val !== 'string' || !isValidEmail(val)) {
        return `${field} must be a valid email address`;
      }
    }
  }
  return null;
}

export function isChannelId(value: string): value is ChannelId {
  return (ALL_CHANNEL_IDS as readonly string[]).includes(value);
}

export function booleanConfigFields(id: ChannelId): string[] {
  const defaults = CHANNEL_META[id].defaults;
  return Object.keys(defaults).filter((key) => typeof defaults[key] === 'boolean');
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
  // URL query values and path segments (e.g. WeCom `?key=...`, webhook `/hooks/<token>`) are
  // credential material too: collect them so responses echoing only part of the URL get redacted.
  for (const val of Object.values(rawConfig)) {
    if (typeof val !== 'string') continue;
    collectUrlSecrets(val, secrets);
  }
  // Webhook custom headers often carry bare tokens ("Authorization: Bearer …"). Collect each header
  // value plus its token parts (without the auth scheme), since upstreams may echo only the bare token.
  const headersRaw = rawConfig.headersJson;
  if (typeof headersRaw === 'string' && headersRaw.trim().startsWith('{')) {
    collectHeaderJsonSecrets(headersRaw, secrets);
  }
  return secrets;
}

const AUTH_SCHEMES = new Set(['bearer', 'basic', 'token', 'apikey', 'api-key', 'digest']);

/** Path segments that plausibly carry credential material (long tokens, ids with digits, mixed case). */
function looksLikePathSecret(segment: string): boolean {
  if (segment.length >= 12) return true;
  if (segment.length >= 4 && /\d/.test(segment)) return true;
  if (segment.length >= 8 && /[a-z]/.test(segment) && /[A-Z]/.test(segment)) return true;
  return false;
}

function collectUrlSecrets(value: string, out: string[]): void {
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  try {
    const url = new URL(trimmed);
    for (const [, paramValue] of url.searchParams) {
      if (paramValue.trim().length > 0) out.push(paramValue);
    }
    for (const segment of url.pathname.split('/')) {
      const decoded = decodeURIComponent(segment);
      if (looksLikePathSecret(decoded)) out.push(decoded);
    }
  } catch {
    // Not a parseable URL; treat as plain value elsewhere.
  }
}

function collectHeaderJsonSecrets(raw: string, out: string[]): void {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    for (const value of Object.values(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (trimmed.length === 0) continue;
      out.push(trimmed);
      for (const part of trimmed.split(/\s+/)) {
        if (part.length >= 4 && !AUTH_SCHEMES.has(part.toLowerCase())) out.push(part);
      }
    }
  } catch {
    // Invalid headersJson is validated elsewhere; nothing to collect here.
  }
}

export function redactSecrets(input: string, secrets: readonly string[]): string {
  if (!input) return '';
  let out = input;

  const variants = new Set<string>();
  const addVariant = (value: string) => {
    // Explicit secrets are redacted regardless of length ("short explicit secrets"); only empty
    // strings are ignored.
    if (value.length === 0) return;
    variants.add(value);
  };
  for (const rawSecret of secrets) {
    if (typeof rawSecret !== 'string') continue;
    const secret = rawSecret.trim();
    if (secret.length === 0) continue;
    addVariant(secret);

    const encoded = encodeURIComponent(secret);
    addVariant(encoded);

    const jsonEscaped = JSON.stringify(secret).slice(1, -1);
    addVariant(jsonEscaped);

    // If the secret itself is a URL, also redact its query values (debug builds/URLs in errors).
    if (/^https?:\/\//i.test(secret)) {
      try {
        const url = new URL(secret);
        for (const [, paramValue] of url.searchParams) {
          addVariant(paramValue);
          addVariant(encodeURIComponent(paramValue));
        }
        for (const segment of url.pathname.split('/')) {
          const decoded = decodeURIComponent(segment);
          if (looksLikePathSecret(decoded)) addVariant(decoded);
        }
      } catch {
        // Not a parseable URL.
      }
    }
  }

  // Replace longest variants first so shorter substrings/prefixes cannot break longer redactions.
  const ordered = Array.from(variants).filter((v) => v.length > 0).sort((a, b) => b.length - a.length);
  for (const variant of ordered) {
    out = out.split(variant).join('[REDACTED]');
  }

  // Defensive pattern scrubbing for common credential formats in URLs/headers
  out = out.replace(/bot\d{5,}:[A-Za-z0-9_-]{15,}/g, 'bot[REDACTED]');
  out = out.replace(/((?:Bearer|Basic|Token|ApiKey|Api-Key)\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]');
  // Redact all URL query parameter values (covers tokens embedded in echoed URLs with arbitrary names)
  out = out.replace(/([?&][^=\s&#"'<>]+=)[^&\s#"'<>]+/g, '$1[REDACTED]');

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
  return safeFetchWithRedirects(url, init, { timeoutMs });
}

async function readBodyLimited(res: Response, maxBytes: number): Promise<string> {
  const body = res.body;
  if (!body) {
    return '';
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let out = '';
  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - received;
      const chunk = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      received += chunk.byteLength;
      out += decoder.decode(chunk, { stream: true });
      if (received >= maxBytes) break;
    }
    out += decoder.decode();
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore cancellation errors
    }
  }
  return out;
}

export async function readResponseExcerpt(
  res: Response,
  secrets: readonly string[],
  maxBytes = MAX_RESPONSE_EXCERPT_BYTES,
): Promise<string> {
  try {
    const text = await readBodyLimited(res, maxBytes);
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
