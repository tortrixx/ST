import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';
import { validateExternalUrl } from '../ssrf';

function renderTemplate(template: string, message: NotificationMessage): string {
  // Single-pass replacement so `$&`/`$1` sequences and `{{...}}` markers inside user content are
  // never re-interpreted or expanded by subsequent replace calls.
  return template.replace(/\{\{\s*(title|body|message)\s*\}\}/g, (_match, key: string) => {
    if (key === 'title') return message.title;
    if (key === 'body') return message.body;
    return `${message.title}\n${message.body}`;
  });
}

export const webhookAdapter: ChannelAdapter = {
  id: 'webhook',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const rawUrl = asNonEmptyString(config.url);
    const methodRaw = (asNonEmptyString(config.method) ?? 'POST').toUpperCase();
    const method = methodRaw === 'PUT' ? 'PUT' : 'POST';
    const template = asNonEmptyString(config.template);
    const headersJsonRaw = asNonEmptyString(config.headersJson);

    if (!rawUrl) {
      return { ok: false, error: 'Webhook requires url' };
    }

    const secrets: string[] = [rawUrl];
    let targetUrl: URL;
    try {
      targetUrl = validateExternalUrl(rawUrl, 'url');
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (headersJsonRaw) {
      secrets.push(headersJsonRaw);
      try {
        const parsed = JSON.parse(headersJsonRaw) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string') {
              headers[k] = v;
              secrets.push(v);
            }
          }
        }
      } catch {
        return { ok: false, error: 'Webhook headersJson must be valid JSON object' };
      }
    }

    const body = template
      ? renderTemplate(template, message)
      : JSON.stringify({
          title: message.title,
          message: message.body,
          metadata: message.metadata ?? {},
          timestamp: new Date().toISOString(),
        });

    try {
      const res = await fetchWithTimeout(targetUrl, {
        method,
        headers,
        body,
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `Webhook HTTP ${res.status}` };
      }
      return { ok: true, status: res.status, responseExcerpt: excerpt };
    } catch (err) {
      return {
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : String(err), secrets),
      };
    }
  },
};
