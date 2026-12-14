import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';

export const telegramAdapter: ChannelAdapter = {
  id: 'telegram',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const botToken = asNonEmptyString(config.botToken);
    const chatId = asNonEmptyString(config.chatId);
    const topicId = asNonEmptyString(config.topicId);

    if (!botToken || !chatId) {
      return { ok: false, error: 'Telegram requires botToken and chatId' };
    }

    const secrets = [botToken];
    const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
    const payload: Record<string, unknown> = {
      chat_id: chatId,
      text: `${message.title}\n\n${message.body}`,
      disable_web_page_preview: true,
    };

    if (topicId) {
      const threadId = Number(topicId);
      if (Number.isInteger(threadId) && threadId > 0) {
        payload.message_thread_id = threadId;
      }
    }

    try {
      const res = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          responseExcerpt: excerpt,
          error: `Telegram HTTP ${res.status}`,
        };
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
