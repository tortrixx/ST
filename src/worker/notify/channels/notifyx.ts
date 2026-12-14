import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';

export const notifyxAdapter: ChannelAdapter = {
  id: 'notifyx',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const apiKey = asNonEmptyString(config.apiKey);
    if (!apiKey) {
      return { ok: false, error: 'NotifyX requires apiKey' };
    }

    const secrets = [apiKey];
    const url = `https://www.notifyx.cn/api/v1/send/${encodeURIComponent(apiKey)}`;

    try {
      const res = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: message.title,
          content: message.body,
          description: message.title,
        }),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `NotifyX HTTP ${res.status}` };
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
