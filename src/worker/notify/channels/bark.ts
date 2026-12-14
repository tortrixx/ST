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

export const barkAdapter: ChannelAdapter = {
  id: 'bark',
  async send(config: Record<string, unknown>, message: NotificationMessage): Promise<ChannelSendResult> {
    const serverUrlRaw = asNonEmptyString(config.serverUrl) ?? 'https://api.day.app';
    const deviceKey = asNonEmptyString(config.deviceKey);
    const isArchive = Boolean(config.isArchive);

    if (!deviceKey) {
      return { ok: false, error: 'Bark requires deviceKey' };
    }

    const secrets = [deviceKey];
    let base: URL;
    try {
      base = validateExternalUrl(serverUrlRaw, 'serverUrl');
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    const endpoint = `${base.origin}${base.pathname.replace(/\/+$/, '')}/push`;
    const payload: Record<string, unknown> = {
      device_key: deviceKey,
      title: message.title,
      body: message.body,
      group: 'SubsTracker',
    };
    if (isArchive) {
      payload.isArchive = 1;
    }

    try {
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(payload),
      });
      const excerpt = await readResponseExcerpt(res, secrets);
      if (!res.ok) {
        return { ok: false, status: res.status, responseExcerpt: excerpt, error: `Bark HTTP ${res.status}` };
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
