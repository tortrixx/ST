import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildResendTestMessage,
  renderEmailHtml,
  renderEmailText,
  type EmailSubscription,
} from '../../src/worker/notify/email-template';
import {
  RESEND_USER_AGENT,
  resendAdapter,
} from '../../src/worker/notify/channels/resend';
import { resetTestDnsResolver, usePublicTestDnsResolver } from './dns-fixture';
import { jsonRequest, setupAdmin } from './http-fixture';
import { MockD1Database } from './mock-d1';
import { validateChannelConfig, type NotificationMessage } from '../../src/worker/notify/channel';
import { describeChannelFailure } from '../../src/client/lib/errors';
import type { Bindings } from '../../src/worker/env';
import { resetRateLimitsForTests } from '../../src/worker/rate-limit';

const SUBSCRIPTION: EmailSubscription = {
  name: 'GitHub Copilot',
  nextBillingDate: '2026-12-17',
  daysRemaining: 2,
  amount: 25,
  currency: 'USD',
  category: 'AI & DevTools',
  renewalPolicy: 'manual_renew',
  calendarType: 'solar',
  intervalValue: 1,
  intervalUnit: 'month',
  notes: '',
};

function reminderMessage(overrides: Partial<NotificationMessage> = {}): NotificationMessage {
  return {
    title: '[Upcoming] GitHub Copilot',
    body: 'Subscription: GitHub Copilot\nStatus: Due in 2 days (2026-12-17)',
    metadata: { ...SUBSCRIPTION },
    ...overrides,
  };
}

function captureFetch() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify({ id: 'email_123' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  return { spy, calls };
}

beforeEach(() => {
  usePublicTestDnsResolver();
  resetRateLimitsForTests();
});

afterEach(() => {
  resetTestDnsResolver();
  vi.restoreAllMocks();
});

describe('Resend HTML email template', () => {
  it('renders a minimal, structured reminder with the subscription details', () => {
    const html = renderEmailHtml(reminderMessage());

    expect(html).toContain('<!doctype html>');
    expect(html).toContain('role="presentation"');
    // The font-family lives inside a double-quoted style attribute; quotes in font names used
    // to terminate that attribute early and silently drop the card width/background.
    const container = html.match(/<table[^>]*class="container"[^>]*>/)?.[0] ?? '';
    const containerStyle = container.match(/\bstyle="([^"]*)"/)?.[1] ?? '';
    expect(containerStyle).toContain('width:600px');
    expect(containerStyle).toContain('font-family:');
    expect(containerStyle).toContain("'Segoe UI'");
    expect(html).toContain('订阅提醒');
    expect(html).toContain('GitHub Copilot');
    expect(html).toContain('还有 2 天');
    expect(html).toContain('下次账单日');
    expect(html).toContain('2026-12-17');
    expect(html).toContain('$25.00 / 每月');
    expect(html).toContain('手动续订');
    expect(html).toContain('AI 与开发工具');
    expect(html).not.toContain('Subscription: GitHub Copilot');
    // No remote images / stylesheets: the email is self-contained.
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/src="https?:/i);
  });

  it('uses a larger, fluid mobile type scale for the main email content', () => {
    const html = renderEmailHtml(reminderMessage());
    expect(html).toContain('class="email-intro"');
    expect(html).toContain('class="email-detail-label"');
    expect(html).toContain('class="email-detail-value"');
    expect(html).toContain('class="email-footer"');
    expect(html).toContain('@media only screen and (max-width:640px)');
    expect(html).toContain('.container { width:100% !important; }');
    expect(html).toContain('.email-intro { font-size:17px !important; line-height:1.6 !important; }');
    expect(html).toContain('.email-detail-value { font-size:17px !important;');
    expect(html).toContain('.email-sub-name { font-size:21px !important; }');
    expect(html).toContain('.email-heading { font-size:27px !important;');
  });

  it('escapes all user-provided values before placing them in HTML', () => {
    const html = renderEmailHtml(
      reminderMessage({
        title: '<script>alert(1)</script>',
        metadata: {
          ...SUBSCRIPTION,
          name: '<img src=x onerror="alert(1)">',
          category: 'R&D <b>',
          notes: 'line one\n<b>line two</b>',
        },
      }),
    );

    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(html).toContain('R&amp;D &lt;b&gt;');
    expect(html).toContain('line one<br>&lt;b&gt;line two&lt;/b&gt;');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('falls back to a readable generic layout for arbitrary /api/notify messages', () => {
    const html = renderEmailHtml({
      title: 'Deploy done <v2>',
      body: 'Line one\nLine two\n\nSecond <paragraph>',
      metadata: { source: 'third_party_api' },
    });

    expect(html).toContain('Deploy done &lt;v2&gt;');
    expect(html).toContain('Line one<br>Line two');
    expect(html).toContain('Second &lt;paragraph&gt;');
    expect(html).not.toContain('下次账单日');
    expect(renderEmailText({ title: 'Deploy done', body: 'Line one\n\nSecond' })).toBe(
      'Line one\n\nSecond',
    );
  });

  it('includes lunar dates when the subscription uses the lunar calendar', () => {
    const html = renderEmailHtml(
      reminderMessage({
        metadata: { ...SUBSCRIPTION, calendarType: 'lunar', nextBillingDate: '2026-12-17' },
      }),
    );

    expect(html).toContain('农历日期');
    expect(html).toMatch(/丙午|冬月|十一月/);
  });

  it('wraps long unbroken text so arbitrary /api/notify messages cannot overflow mobile', () => {
    const long = 'https://example.com/' + 'a'.repeat(300);
    const html = renderEmailHtml({ title: 'Long', body: long, metadata: { source: 'third_party_api' } });
    expect(html).toContain('overflow-wrap:anywhere');
    expect(html).toContain(long);
  });

  it('falls back to the generic body when a subscriptions array is only partly valid', () => {
    const html = renderEmailHtml(
      reminderMessage({
        body: 'Fallback body',
        metadata: { subscriptions: [{ ...SUBSCRIPTION }, { name: 'missing fields' }] },
      }),
    );
    expect(html).toContain('Fallback body');
    expect(html).not.toContain('下次账单日');
  });

  it('keeps older metadata without the newer display fields renderable', () => {
    const html = renderEmailHtml({
      title: '[Upcoming] Legacy',
      body: 'Subscription: Legacy',
      metadata: {
        name: 'Legacy',
        nextBillingDate: '2026-12-20',
        daysRemaining: 5,
        amount: 12,
        currency: 'CNY',
      },
    });
    expect(html).toContain('Legacy');
    expect(html).toContain('还有 5 天');
    expect(html).toContain('¥12.00');
    expect(html).not.toContain('undefined');
    expect(html).not.toContain('续订策略');
  });

  it('does not resolve custom categories or policies through Object.prototype', () => {
    const html = renderEmailHtml(
      reminderMessage({
        metadata: { ...SUBSCRIPTION, category: 'constructor', renewalPolicy: 'toString' },
      }),
    );
    expect(html).toContain('constructor');
    expect(html).toContain('toString');
    expect(html).not.toContain('function Object');
    expect(html).not.toContain('function toString');
  });

  it('builds sample "today" dates in the configured timezone, not the UTC date', () => {
    const message = buildResendTestMessage(new Date('2026-12-14T16:30:00.000Z'), 'Asia/Shanghai');
    const html = renderEmailHtml(message);
    // UTC is still 2026-12-14 but Shanghai is already 2026-12-15.
    expect(html).toContain('2026-12-13');
    expect(html).toContain('2026-12-15');
    expect(html).toContain('2026-12-18');
  });

  it('validates the Resend email syntax more strictly than non-empty', () => {
    for (const value of ['a..b@example.com', 'a@example.com.', 'a@-example.com', 'admin', 'a@example']) {
      expect(validateChannelConfig('resend', { fromEmail: value, toEmail: 'me@example.com' }), value)
        .toBe('fromEmail must be a valid email address');
    }
    expect(validateChannelConfig('resend', { fromEmail: 'alerts+subs@example.co.uk', toEmail: '' })).toBeNull();
    expect(validateChannelConfig('resend', { fromEmail: 'alerts@example.com', toEmail: 'bad' }))
      .toBe('toEmail must be a valid email address');
  });

  it('renders the three-status channel-test sample and the matching text fallback', () => {
    const message = buildResendTestMessage(new Date('2026-12-15T00:00:00.000Z'));
    const html = renderEmailHtml(message);

    expect(message.metadata?.sample).toBe(true);
    expect(html).toContain('邮件测试 · 示例订阅');
    expect(html).toContain('示例 · Netflix');
    expect(html).toContain('已逾期 2 天');
    expect(html).toContain('示例 · iCloud');
    expect(html).toContain('今天到期');
    expect(html).toContain('示例 · Spotify');
    expect(html).toContain('还有 3 天');
    expect(html).toContain('以下是示例订阅，用于预览真实提醒邮件的样式。');

    const text = renderEmailText(message);
    expect(text).toContain('示例 · Netflix — 已逾期 2 天');
    expect(text).toContain('下次账单日：2026-12-13');
    expect(text).not.toContain('<table');
  });
});

describe('Resend failure guidance', () => {
  it('turns common Resend failures into actionable Chinese guidance', () => {
    expect(describeChannelFailure('Resend requires apiKey, fromEmail, and toEmail')).toContain(
      '请填写 Resend API 密钥、发件人邮箱和收件人邮箱',
    );
    expect(describeChannelFailure('Resend HTTP 403 · The example.com domain is not verified.')).toContain(
      '发件域名尚未在 Resend 验证',
    );
    expect(describeChannelFailure('Resend HTTP 403 · You can only send testing emails to your own email address')).toContain(
      '只能向 Resend 账户自己的邮箱发送测试邮件',
    );
    expect(describeChannelFailure('Resend HTTP 401 · API key is invalid')).toContain('Resend API 密钥无效');
  });
});

describe('Resend adapter', () => {
  it('sends HTML + text and includes the User-Agent Resend requires', async () => {
    const { calls } = captureFetch();
    const result = await resendAdapter.send(
      {
        apiKey: 're_secret_key_123',
        fromEmail: 'alerts@example.com',
        fromName: 'SubsTracker',
        toEmail: 'me@example.com',
      },
      reminderMessage(),
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('authorization')).toBe('Bearer re_secret_key_123');
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('user-agent')).toBe(RESEND_USER_AGENT);
    expect(RESEND_USER_AGENT).not.toBe('');

    const body = JSON.parse(String(calls[0].init.body)) as {
      from: string;
      to: string[];
      subject: string;
      html: string;
      text: string;
    };
    expect(body.from).toBe('"SubsTracker" <alerts@example.com>');
    expect(body.to).toEqual(['me@example.com']);
    expect(body.subject).toBe('[Upcoming] GitHub Copilot');
    expect(body.html).toContain('还有 2 天');
    expect(body.html).toContain('$25.00 / 每月');
    expect(body.text).toContain('GitHub Copilot — 还有 2 天');
    expect(body.text).not.toContain('<table');
  });

  it('strips line breaks and angle brackets from the display name', async () => {
    const { calls } = captureFetch();
    await resendAdapter.send(
      {
        apiKey: 're_secret_key_123',
        fromEmail: 'alerts@example.com',
        fromName: 'Evil\r\nBcc: <x>',
        toEmail: 'me@example.com',
      },
      reminderMessage(),
    );
    const body = JSON.parse(String(calls[0].init.body)) as { from: string };
    expect(body.from).not.toContain('\n');
    expect(body.from).not.toContain('<x>');
    expect(body.from).toContain('<alerts@example.com>');
  });

  it('quotes display names with commas and preserves apostrophes', async () => {
    const { calls } = captureFetch();
    await resendAdapter.send(
      {
        apiKey: 're_secret_key_123',
        fromEmail: 'alerts@example.com',
        fromName: "Acme, Inc. O'Reilly",
        toEmail: 'me@example.com',
      },
      reminderMessage(),
    );
    const body = JSON.parse(String(calls[0].init.body)) as { from: string };
    expect(body.from).toBe('"Acme, Inc. O\'Reilly" <alerts@example.com>');
  });

  it('returns a sanitized failure result when Resend rejects a request', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ statusCode: 401, message: 'API key is invalid' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const result = await resendAdapter.send(
      { apiKey: 're_leaky_key_123', fromEmail: 'a@example.com', toEmail: 'b@example.com' },
      reminderMessage(),
    );
    expect(result).toMatchObject({ ok: false, status: 401, error: 'Resend HTTP 401' });
    expect(result.responseExcerpt).toContain('API key is invalid');
    expect(result.responseExcerpt).not.toContain('re_leaky_key_123');
  });

  it('rejects an autofilled account name as an email instead of saving it silently', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    const put = await jsonRequest(env, '/api/channels/resend', {
      method: 'PUT',
      cookie,
      body: {
        enabled: true,
        config: {
          apiKey: 're_route_key_123',
          fromEmail: 'admin',
          toEmail: 'me@example.com',
        },
      },
    });
    expect(put.status).toBe(400);
    expect(put.body).toMatchObject({
      code: 'VALIDATION_ERROR',
      error: 'fromEmail must be a valid email address',
    });

    const { spy } = captureFetch();
    const direct = await resendAdapter.send(
      { apiKey: 're_route_key_123', fromEmail: 'admin', toEmail: 'me@example.com' },
      reminderMessage(),
    );
    expect(direct.ok).toBe(false);
    expect(direct.error).toBe('fromEmail must be a valid email address');
    expect(spy).not.toHaveBeenCalled();

    // Legacy/autofilled values must still be disable-able and clearable; validation only blocks
    // enabled saves/tests, not the recovery path.
    const disable = await jsonRequest<{ channel: { enabled: boolean; hasSecret: Record<string, boolean> } }>(
      env,
      '/api/channels/resend',
      {
        method: 'PUT',
        cookie,
        body: {
          enabled: false,
          config: { fromEmail: 'admin', toEmail: 'me@example.com' },
          clearSecrets: ['apiKey'],
        },
      },
    );
    expect(disable.status).toBe(200);
    expect(disable.body.channel.enabled).toBe(false);

    const enableAgain = await jsonRequest<{ code?: string; error?: string }>(env, '/api/channels/resend', {
      method: 'PUT',
      cookie,
      body: { enabled: true },
    });
    expect(enableAgain.status).toBe(400);
    expect(enableAgain.body.error).toBe('fromEmail must be a valid email address');
  });

  it('uses the sample message for the channel test route and sends the required headers', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);
    const put = await jsonRequest(env, '/api/channels/resend', {
      method: 'PUT',
      cookie,
      body: {
        enabled: true,
        config: {
          apiKey: 're_route_key_123',
          fromEmail: 'alerts@example.com',
          fromName: 'SubsTracker',
          toEmail: 'me@example.com',
        },
      },
    });
    expect(put.status).toBe(200);

    const { calls } = captureFetch();
    const testRes = await jsonRequest<{ ok: boolean; channelId: string }>(
      env,
      '/api/channels/resend/test',
      { method: 'POST', cookie },
    );
    expect(testRes.status).toBe(200);
    expect(testRes.body).toMatchObject({ ok: true, channelId: 'resend' });
    expect(calls).toHaveLength(1);

    const payload = JSON.parse(String(calls[0].init.body)) as { html: string; text: string; subject: string };
    expect(payload.subject).toContain('测试通知');
    expect(payload.html).toContain('示例 · Netflix');
    expect(payload.html).toContain('示例 · Spotify');
    expect(payload.text).toContain('邮件测试');
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('user-agent')).toBe(RESEND_USER_AGENT);
  });
});
