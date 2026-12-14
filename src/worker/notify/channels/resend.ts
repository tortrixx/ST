import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';

export const resendAdapter: ChannelAdapter = {
  id: 'resend',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const apiKey = asNonEmptyString(config.apiKey);
    const fromEmail = asNonEmptyString(config.fromEmail);
    const fromName = asNonEmptyString(config.fromName) ?? 'SubsTracker';
    const toEmail = asNonEmptyString(config.toEmail);

    if (!apiKey || !fromEmail || !toEmail) {
      return { ok: false, error: 'Resend requires apiKey, fromEmail, and toEmail' };
    }

    const secrets = [apiKey];
    const from = `${fromName} <${fromEmail}>`;

    try {
      const res = await fetchWithTimeout('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          from,
          to: [toEmail],
          subject: message.title,
          text: message.body,
        }),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `Resend HTTP ${res.status}` };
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
