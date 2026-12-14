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

export const gotifyAdapter: ChannelAdapter = {
  id: 'gotify',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const serverUrlRaw = asNonEmptyString(config.serverUrl);
    const appToken = asNonEmptyString(config.appToken);

    if (!serverUrlRaw || !appToken) {
      return { ok: false, error: 'Gotify requires serverUrl and appToken' };
    }

    const secrets = [appToken];
    let base: URL;
    try {
      base = validateExternalUrl(serverUrlRaw, 'serverUrl');
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, '')}/message`;

    try {
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Gotify-Key': appToken,
        },
        body: JSON.stringify({
          title: message.title,
          message: message.body,
          priority: 5,
        }),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `Gotify HTTP ${res.status}` };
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
