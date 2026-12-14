import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';

export const pushplusAdapter: ChannelAdapter = {
  id: 'pushplus',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const token = asNonEmptyString(config.token);
    const topic = asNonEmptyString(config.topic);
    const channel = asNonEmptyString(config.channel) ?? 'wechat';

    if (!token) {
      return { ok: false, error: 'PushPlus requires token' };
    }

    const secrets = [token];
    const payload: Record<string, unknown> = {
      token,
      title: message.title,
      content: message.body,
      template: 'txt',
      channel,
    };
    if (topic) {
      payload.topic = topic;
    }

    try {
      const res = await fetchWithTimeout('https://www.pushplus.plus/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `PushPlus HTTP ${res.status}` };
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
