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

export const wecomAdapter: ChannelAdapter = {
  id: 'wecom',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const webhookUrl = asNonEmptyString(config.webhookUrl);
    const msgType = asNonEmptyString(config.msgType) === 'text' ? 'text' : 'markdown';
    const atMobilesRaw = asNonEmptyString(config.atMobiles) ?? '';
    const atAll = Boolean(config.atAll);

    if (!webhookUrl) {
      return { ok: false, error: 'WeCom requires webhookUrl' };
    }

    const secrets = [webhookUrl];
    let targetUrl: URL;
    try {
      targetUrl = validateExternalUrl(webhookUrl, 'webhookUrl');
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    const mentionedList = atAll ? ['@all'] : [];
    const mentionedMobileList = atMobilesRaw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const payload =
      msgType === 'text'
        ? {
            msgtype: 'text',
            text: {
              content: `${message.title}\n\n${message.body}`,
              mentioned_list: mentionedList,
              mentioned_mobile_list: mentionedMobileList,
            },
          }
        : {
            msgtype: 'markdown',
            markdown: {
              content: `### ${message.title}\n\n${message.body}`,
            },
          };

    try {
      const res = await fetchWithTimeout(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `WeCom HTTP ${res.status}` };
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
