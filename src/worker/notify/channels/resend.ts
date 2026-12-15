import {
  asNonEmptyString,
  fetchWithTimeout,
  readResponseExcerpt,
  redactSecrets,
  validateChannelConfig,
  type ChannelAdapter,
  type ChannelSendResult,
  type NotificationMessage,
} from '../channel';
import { renderEmailHtml, renderEmailText } from '../email-template';

export const RESEND_USER_AGENT = 'SubsTracker/4.0.0';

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

    const emailError = validateChannelConfig('resend', config);
    if (emailError) return { ok: false, error: emailError };

    const secrets = [apiKey];
    // Resend accepts a display name before `<email>`. Quote it so commas/parentheses ("Acme, Inc.")
    // are not parsed as multiple addresses, and remove control/angle characters; keep apostrophes.
    const displayName = fromName
      .replace(/[\r\n\t<>]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"');
    const from = displayName ? `"${displayName}" <${fromEmail}>` : fromEmail;

    try {
      const res = await fetchWithTimeout('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          // Resend rejects direct API calls without a User-Agent (Cloudflare error 1010).
          'User-Agent': RESEND_USER_AGENT,
        },
        body: JSON.stringify({
          from,
          to: [toEmail],
          subject: message.title,
          html: renderEmailHtml(message),
          text: renderEmailText(message),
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
