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

export const ntfyAdapter: ChannelAdapter = {
  id: 'ntfy',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const serverUrlRaw = asNonEmptyString(config.serverUrl) ?? 'https://ntfy.sh';
    const topic = asNonEmptyString(config.topic);
    const token = asNonEmptyString(config.token);

    if (!topic) {
      return { ok: false, error: 'ntfy requires topic' };
    }

    const secrets = token ? [token] : [];
    let base: URL;
    try {
      base = validateExternalUrl(serverUrlRaw, 'serverUrl');
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, '')}/${encodeURIComponent(topic)}`;
    const headers: Record<string, string> = {
      Title: message.title,
      'Content-Type': 'text/plain; charset=utf-8',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers,
        body: message.body,
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `ntfy HTTP ${res.status}` };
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
