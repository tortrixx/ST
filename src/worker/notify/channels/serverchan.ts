import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';

export const serverchanAdapter: ChannelAdapter = {
  id: 'serverchan',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const sendKey = asNonEmptyString(config.sendKey);
    if (!sendKey) {
      return { ok: false, error: 'ServerChan requires sendKey' };
    }

    const secrets = [sendKey];
    const url = `https://sctapi.ftqq.com/${encodeURIComponent(sendKey)}.send`;

    try {
      const res = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: message.title,
          desp: message.body,
        }),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `ServerChan HTTP ${res.status}` };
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
