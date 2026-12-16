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
import { runScheduler } from '../../src/worker/scheduler';
import { createSubscription } from '../../src/worker/db/repositories';
import { sha256Hex } from '../../src/worker/auth/crypto';
import type { Subscription } from '../../src/domain/types';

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
  it.each([
    [-1, '#B3261E'], [0, '#8A6100'], [1, '#107655'], [7, '#107655'], [8, '#555D67'],
  ])('renders the expiry colour for %i days', (daysRemaining, ink) => {
    const html = renderEmailHtml(reminderMessage({ metadata: { ...SUBSCRIPTION, ruleKey: 'offset_1', daysRemaining } }));
    expect(html.match(/class="email-pill"[^>]+>/)?.[0]).toContain(`color:${ink};`);
    expect(html).toContain('>订阅到期提醒</p>');
    expect(html).toContain('style="table-layout:fixed;"');
  });

  it('renders a pure-white editorial reminder with the subscription details', () => {
    const html = renderEmailHtml(reminderMessage());

    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<html lang="zh-CN" xmlns="http://www.w3.org/1999/xhtml">');
    expect(html).toContain('<meta name="color-scheme" content="light">');
    expect(html).toContain('<meta name="supported-color-schemes" content="light">');
    expect(html).toContain('<o:PixelsPerInch>96</o:PixelsPerInch>');
    expect(html).toContain('role="presentation"');
    // No gray outer shell or bordered card
    expect(html).toContain('background-color:#ffffff;');
    expect(html).not.toContain('#F5F5F3');
    expect(html).not.toContain('border-radius:14px');
    // The font-family lives inside a double-quoted style attribute; quotes in font names used
    // to terminate that attribute early and silently drop the container width/background.
    const container = html.match(/<table[^>]*class="container"[^>]*>/)?.[0] ?? '';
    const containerStyle = container.match(/\bstyle="([^"]*)"/)?.[1] ?? '';
    expect(containerStyle).toMatch(/(?:^|;)width:100%;/);
    expect(containerStyle).toContain('max-width:640px');
    expect(containerStyle).toContain('font-family:');
    expect(containerStyle).toContain("'Segoe UI'");
    expect(containerStyle).toContain("'PingFang SC'");
    expect(containerStyle).toContain("'Hiragino Sans GB'");
    expect(containerStyle).toContain("'Microsoft YaHei'");
    expect(html).toContain('SubsTracker · 订阅管理');
    expect(html).toContain('[Upcoming] GitHub Copilot');
    expect(html).toContain('GitHub Copilot');
    expect(html).toContain('2 天后到期');
    expect(html).toContain('到期日期');
    expect(html).toContain('2026-12-17');
    expect(html).toContain('$25.00 / 每月');
    expect(html).toContain('手动续订');
    expect(html).toContain('AI 与开发工具');
    expect(html).toContain('此邮件由 SubsTracker 自动发送，请及时处理相关订阅事务。');
    expect(html).not.toContain('Subscription: GitHub Copilot');
    // No remote images / stylesheets / scripts: the email is self-contained.
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/src="https?:/i);
  });

  it('uses the responsive mobile type scale for the 680px breakpoint', () => {
    const html = renderEmailHtml(reminderMessage());
    expect(html).toContain('class="email-eyebrow"');
    expect(html).toContain('class="title"');
    expect(html).toContain('class="email-intro"');
    expect(html).toContain('class="email-detail-label"');
    expect(html).toContain('class="email-detail-value"');
    expect(html).toContain('class="email-footer"');
    expect(html).toContain('@media only screen and (max-width:680px)');
    expect(html).toContain('.container { width:100% !important; max-width:100% !important; }');
    expect(html).toContain('.content-pad { padding:24px 20px 24px 20px !important; }');
    expect(html).toContain('.title { font-size:22px !important; }');
    expect(html).toContain('.email-sub-name { font-size:17px !important; }');
    expect(html).toContain('.email-detail-label { width:78px !important; font-size:13.5px !important; }');
    expect(html).toContain('.email-detail-value { font-size:15px !important; }');
    expect(html).toContain('.email-intro { font-size:15px !important; }');
    expect(html).toContain('.email-paragraph { font-size:15.5px !important; }');
    expect(html).toContain('.email-footer { font-size:12.5px !important; }');
  });

  it('escapes all 5 HTML special chars in user-provided and metadata values', () => {
    const html = renderEmailHtml(
      reminderMessage({
        title: "<script>alert('1')</script>",
        metadata: {
          ...SUBSCRIPTION,
          name: '<img src=x onerror="alert(1)">',
          category: "R&D '<b>",
          renewalPolicy: 'custom"<policy>',
          notes: "line one\n<b>'line two'</b>",
          timezone: '<script>alert(1)</script>',
          sentAt: '<img src=x>',
        },
      }),
    );

    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(html).toContain('R&amp;D &#39;&lt;b&gt;');
    expect(html).toContain('custom&quot;&lt;policy&gt;');
    expect(html).toContain('line one<br>&lt;b&gt;&#39;line two&#39;&lt;/b&gt;');
    expect(html).toContain('&lt;script&gt;alert(&#39;1&#39;)&lt;/script&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>alert');
  });

  it('falls back to a readable generic layout for arbitrary /api/notify messages', () => {
    const html = renderEmailHtml({
      title: 'Deploy done <v2>',
      body: 'Line one\nLine two\n\nSecond <paragraph>',
      metadata: {
        source: 'third_party_api',
        timezone: 'Asia/Shanghai',
        sentAt: '2026-12-15T01:00:00.000Z',
      },
    });

    expect(html).toContain('Deploy done &lt;v2&gt;');
    expect(html).toContain('Line one<br>Line two');
    expect(html).toContain('Second &lt;paragraph&gt;');
    expect(html).toContain('此邮件由 SubsTracker 自动发送，请勿直接回复。');
    expect(html).toContain('发送时间: 2026-12-15 09:00:00 &nbsp;|&nbsp; 当前时区: Asia/Shanghai (UTC+8)');
    expect(html).not.toContain('到期日期');
    expect(renderEmailText({ title: 'Deploy done', body: 'Line one\n\nSecond' })).toBe(
      'Line one\n\nSecond',
    );
  });

  it('includes lunar dates in the expected detail row order for HTML and text', () => {
    const msg = reminderMessage({
      metadata: {
        ...SUBSCRIPTION,
        calendarType: 'lunar',
        nextBillingDate: '2026-12-17',
        notes: '请提前确认卡内余额',
        timezone: 'Asia/Shanghai',
        sentAt: '2026-12-15T01:00:00.000Z',
      },
    });
    const html = renderEmailHtml(msg);

    expect(html).toContain('农历日期');
    expect(html).toMatch(/丙午|冬月|十一月/);

    const idxDate = html.indexOf('到期日期');
    const idxAmount = html.indexOf('金额');
    const idxLunar = html.indexOf('农历日期');
    const idxPolicy = html.indexOf('续订策略');
    const idxCategory = html.indexOf('分类');
    const idxNotes = html.indexOf('备注');
    expect(idxDate).toBeGreaterThan(-1);
    expect(idxAmount).toBeGreaterThan(idxDate);
    expect(idxLunar).toBeGreaterThan(idxAmount);
    expect(idxPolicy).toBeGreaterThan(idxLunar);
    expect(idxCategory).toBeGreaterThan(idxPolicy);
    expect(idxNotes).toBeGreaterThan(idxCategory);

    const text = renderEmailText(msg);
    expect(text).toContain('到期日期：2026-12-17');
    expect(text).toContain('金额：$25.00 / 每月');
    expect(text).toContain('农历日期：');
    expect(text).toContain('续订策略：手动续订');
    expect(text).toContain('分类：AI 与开发工具');
    expect(text).toContain('备注：请提前确认卡内余额');
    expect(text).toContain('发送时间: 2026-12-15 09:00:00 | 当前时区: Asia/Shanghai (UTC+8)');
  });

  it('omits the lunar row without throwing when a lunar subscription has a corrupt or out-of-range date', () => {
    for (const badDate of ['not-a-date', '1899-01-01']) {
      const msg = reminderMessage({
        metadata: {
          ...SUBSCRIPTION,
          calendarType: 'lunar',
          nextBillingDate: badDate,
        },
      });
      const html = renderEmailHtml(msg);
      expect(html).toContain('GitHub Copilot');
      expect(html).toContain(badDate);
      expect(html).not.toContain('农历日期');

      const text = renderEmailText(msg);
      expect(text).toContain('GitHub Copilot');
      expect(text).toContain(`到期日期：${badDate}`);
      expect(text).not.toContain('农历日期');
    }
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
    expect(html).not.toContain('到期日期');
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
    expect(html).toContain('5 天后到期');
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

  it('deduplicates preheader when title already starts with the first subscription name', () => {
    const pad = '&#847;&nbsp;'.repeat(30);
    const withPrefix = renderEmailHtml(
      reminderMessage({ title: 'GitHub Copilot 即将到期' }),
    );
    expect(withPrefix).toContain(`>GitHub Copilot 即将到期${pad}</div>`);

    const scheduled = renderEmailHtml(
      reminderMessage({ title: '[Upcoming] GitHub Copilot', metadata: { ...SUBSCRIPTION, ruleKey: 'offset_2' } }),
    );
    expect(scheduled).toContain(`>2 天后到期 · 2026-12-17${pad}</div>`);
    expect(scheduled).not.toContain('GitHub Copilot：GitHub Copilot');
    const localized = reminderMessage({
      title: '服务续费提示', metadata: { ...SUBSCRIPTION, ruleKey: 'offset_2' },
    });
    expect(renderEmailHtml(localized)).toContain(`>2 天后到期 · 2026-12-17${pad}</div>`);
    expect(renderEmailText(localized).split('\n')[0]).toBe('订阅到期提醒');
    const withoutPrefix = renderEmailHtml(reminderMessage({ title: '提醒' }));
    expect(withoutPrefix).toContain(
      `>提醒：GitHub Copilot — 2 天后到期${pad}</div>`,
    );

    const generic = renderEmailHtml({
      title: 'System Alert',
      body: 'Body text',
    });
    expect(generic).toContain(`>System Alert${pad}</div>`);
  });

  it('formats timezone offsets (including UTC -> UTC+0 and DST) and falls back on invalid metadata', () => {
    const utcHtml = renderEmailHtml(
      reminderMessage({
        metadata: { ...SUBSCRIPTION, timezone: 'UTC', sentAt: '2026-12-15T01:02:03.000Z' },
      }),
    );
    expect(utcHtml).toContain('发送时间: 2026-12-15 01:02:03 &nbsp;|&nbsp; 当前时区: UTC (UTC+0)');

    const nyHtml = renderEmailHtml(
      reminderMessage({
        metadata: {
          ...SUBSCRIPTION,
          timezone: 'America/New_York',
          sentAt: '2026-12-15T01:00:00.000Z',
        },
      }),
    );
    expect(nyHtml).toContain(
      '发送时间: 2026-12-14 20:00:00 &nbsp;|&nbsp; 当前时区: America/New_York (UTC-5)',
    );

    const fallbackHtml = renderEmailHtml(
      reminderMessage({
        metadata: { ...SUBSCRIPTION, timezone: 'Invalid/Timezone', sentAt: 'not-a-valid-date' },
      }),
    );
    expect(fallbackHtml).toContain('当前时区: Asia/Shanghai (UTC+8)');
    expect(fallbackHtml).toMatch(/发送时间: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);

    // Invalid timezone passed to buildResendTestMessage also safely falls back to Asia/Shanghai
    const sampleFallback = buildResendTestMessage(
      new Date('2026-12-14T16:30:00.000Z'),
      'Invalid/Timezone',
    );
    expect(sampleFallback.metadata?.timezone).toBe('Asia/Shanghai');
    expect(renderEmailHtml(sampleFallback)).toContain('2026-12-15 00:30:00');
  });

  it('builds sample "today" dates in the configured timezone, not the UTC date', () => {
    const message = buildResendTestMessage(new Date('2026-12-14T16:30:00.000Z'), 'Asia/Shanghai');
    const html = renderEmailHtml(message);
    // UTC is still 2026-12-14 but Shanghai is already 2026-12-15.
    expect(html).toContain('2026-12-13');
    expect(html).toContain('2026-12-15');
    expect(html).toContain('2026-12-18');
    expect(html).toContain('2026-12-15 00:30:00');
    expect(html).toContain('Asia/Shanghai (UTC+8)');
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

    expect(message.title).toBe('订阅管理 - 测试通知（示例数据）');
    expect(message.metadata?.sample).toBe(true);
    expect(message.metadata?.timezone).toBe('Asia/Shanghai');
    expect(message.metadata?.sentAt).toBe('2026-12-15T00:00:00.000Z');
    expect(html).toContain('订阅管理 - 测试通知（示例数据）');
    expect(html).toContain('示例 · Netflix');
    expect(html).toContain('已过期 2 天');
    expect(html).toContain('示例 · iCloud');
    expect(html).toContain('今天到期');
    expect(html).toContain('示例 · Spotify');
    expect(html).toContain('3 天后到期');
    expect(html).toContain('以下是示例订阅，用于预览真实提醒邮件的样式。测试配置成功后，提醒将按实际订阅数据发送。');
    expect(html).toContain('2026-12-15 08:00:00');
    expect(html).toContain('Asia/Shanghai (UTC+8)');

    const text = renderEmailText(message);
    expect(html).toContain('>订阅提醒预览</p>');
    expect(text.split('\n')[0]).toBe('订阅提醒预览');
    expect(text).toContain('订阅管理 - 测试通知（示例数据）');
    expect(text).toContain('示例 · Netflix — 已过期 2 天');
    expect(text).toContain('到期日期：2026-12-13');
    expect(text).toContain('发送时间: 2026-12-15 08:00:00 | 当前时区: Asia/Shanghai (UTC+8)');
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
    expect(body.html).toContain('2 天后到期');
    expect(body.html).toContain('$25.00 / 每月');
    expect(body.text).toContain('GitHub Copilot — 2 天后到期');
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

  it('escapes backslashes and double quotes in the display name', async () => {
    const { calls } = captureFetch();
    await resendAdapter.send(
      {
        apiKey: 're_secret_key_123',
        fromEmail: 'alerts@example.com',
        fromName: 'Acme \\ "Ops"',
        toEmail: 'me@example.com',
      },
      reminderMessage(),
    );
    const body = JSON.parse(String(calls[0].init.body)) as { from: string };
    expect(body.from).toBe('"Acme \\\\ \\"Ops\\"" <alerts@example.com>');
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
    expect(payload.text).toContain('订阅管理 - 测试通知（示例数据）');
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('user-agent')).toBe(RESEND_USER_AGENT);
  });

  it('delivers structured email with configured timezone and sentAt from runScheduler, test-notify, and /api/notify', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Tokyo' });

    const sub: Subscription = {
      id: 'sub-e2e-email',
      name: 'Linear Team',
      category: 'Productivity',
      status: 'active',
      renewalPolicy: 'manual_renew',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      endOfMonth: false,
      startDate: '2026-11-18',
      nextBillingDate: '2026-12-18',
      amount: 16,
      currency: 'USD',
      reminderOffsetsDays: [3],
      overdueRepeatHours: null,
      overdueAcknowledgedAt: null,
      notes: 'Annual workspace plan',
      createdAt: '2026-11-18T00:00:00.000Z',
      updatedAt: '2026-11-18T00:00:00.000Z',
    };
    await createSubscription(db, sub);
    const putChannel = await jsonRequest(env, '/api/channels/resend', {
      method: 'PUT',
      cookie,
      body: {
        enabled: true,
        config: {
          apiKey: 're_e2e_key_123',
          fromEmail: 'alerts@example.com',
          fromName: 'SubsTracker',
          toEmail: 'me@example.com',
        },
      },
    });
    expect(putChannel.status).toBe(200);

    const { calls } = captureFetch();

    // 1. Scheduler -> Resend E2E (2026-12-15 10:00 JST)
    const run = await runScheduler(env, new Date('2026-12-15T01:00:00.000Z'));
    expect(run.sentCount).toBe(1);
    expect(calls).toHaveLength(1);
    const schedBody = JSON.parse(String(calls[0].init.body)) as { html: string; text: string; subject: string };
    expect(schedBody.subject).toBe('[Upcoming] Linear Team');
    expect(schedBody.html).toContain('3 天后到期');
    expect(schedBody.html).toContain('发送时间: 2026-12-15 10:00:00 &nbsp;|&nbsp; 当前时区: Asia/Tokyo (UTC+9)');
    expect(schedBody.text).toContain('发送时间: 2026-12-15 10:00:00 | 当前时区: Asia/Tokyo (UTC+9)');

    // 2. /:id/test-notify passes timezone & sentAt
    const testNotify = await jsonRequest<{ ok: boolean }>(env, `/api/subscriptions/${sub.id}/test-notify`, {
      method: 'POST',
      cookie,
    });
    expect(testNotify.status).toBe(200);
    expect(testNotify.body.ok).toBe(true);
    expect(calls).toHaveLength(2);
    const subTestBody = JSON.parse(String(calls[1].init.body)) as { html: string };
    expect(subTestBody.html).toContain('当前时区: Asia/Tokyo (UTC+9)');

    // 3. /api/notify passes timezone & sentAt in generic email
    const token = 'thirdparty_secret_token_123';
    const tokenHash = await sha256Hex(token);
    await db
      .prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind('third_party_token_hash', tokenHash, '2026-12-15T00:00:00.000Z')
      .run();
    const thirdPartyRes = await jsonRequest<{ ok: boolean; sentCount: number }>(env, '/api/notify', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'CF-Connecting-IP': '198.51.100.201',
      },
      body: {
        title: 'Deploy Notice',
        message: 'Release v4.1 deployed',
        channelIds: ['resend'],
      },
    });
    expect(thirdPartyRes.status).toBe(200);
    expect(thirdPartyRes.body.ok).toBe(true);
    expect(calls).toHaveLength(3);
    const notifyBody = JSON.parse(String(calls[2].init.body)) as { html: string; text: string };
    expect(notifyBody.html).toContain('此邮件由 SubsTracker 自动发送，请勿直接回复。');
    expect(notifyBody.html).toContain('当前时区: Asia/Tokyo (UTC+9)');
    expect(notifyBody.text).toBe('Release v4.1 deployed');
  });
});
