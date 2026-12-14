import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';

export const wpushAdapter: ChannelAdapter = {
  id: 'wpush',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const apiKey = asNonEmptyString(config.apiKey);
    const channel = asNonEmptyString(config.channel) ?? 'wechat';
    const topicCode = asNonEmptyString(config.topicCode);

    if (!apiKey) {
      return { ok: false, error: 'WPush requires apiKey' };
    }

    const secrets = [apiKey];
    const payload: Record<string, unknown> = {
      apikey: apiKey,
      title: message.title,
      content: message.body,
      channel,
    };
    if (topicCode) {
      payload.topic_code = topicCode;
    }

    try {
      const res = await fetchWithTimeout('https://api.wpush.cn/api/v1/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `WPush HTTP ${res.status}` };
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
