import { addDaysYmd, solarToLunar, todayYmd } from '../../domain/index';
import type { NotificationMessage } from './channel';

/**
 * Resend HTML emails.
 *
 * The layout follows the minimal, text-led style used by SubsTracker's
 * previous email channel: a white card on a soft neutral page, a single ink
 * colour, small caps, hairline separators and a compact status pill. All
 * styles are inline (with a small responsive `<style>` block), everything
 * rendered from subscription data is HTML-escaped, and no remote assets are
 * used so the email stays readable in Gmail, Apple Mail and Outlook.
 */

const INK = '#1F2225';
const MUTED = '#8A8F94';
const HAIRLINE = '#E8E8E6';
const ROW_HAIRLINE = '#F1F1EE';
const PAGE = '#F5F5F3';
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

const STATUS_TONES = {
  ok: { bg: '#E6FAF3', color: '#107655' },
  warn: { bg: '#FFF3D6', color: '#8A6100' },
  danger: { bg: '#FDECEA', color: '#B3261E' },
} as const;

const POLICY_LABELS: Record<string, string> = {
  manual_renew: '手动续订',
  auto_advance: '自动顺延',
  reset_on_pay: '按实付日重置',
};

const CATEGORY_LABELS: Record<string, string> = {
  'Cloud & Hosting': '云服务与托管',
  'AI & DevTools': 'AI 与开发工具',
  'Media & Streaming': '影音与流媒体',
  Productivity: '效率工具',
  'Domains & DNS': '域名与 DNS',
  'Telecom & Utility': '通信与公用事业',
  Membership: '会员订阅',
  'Finance & Security': '金融与安全',
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  CNY: '¥',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  HKD: 'HK$',
  TWD: 'NT$',
  SGD: 'S$',
  AUD: 'A$',
  CAD: 'C$',
  KRW: '₩',
};

export interface EmailSubscription {
  name: string;
  nextBillingDate: string;
  daysRemaining: number;
  amount: number | null;
  currency: string;
  category: string;
  renewalPolicy: string;
  calendarType: string;
  intervalValue: number;
  intervalUnit: string;
  notes: string;
}

function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function lookup(table: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function textOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readSubscription(value: unknown): EmailSubscription | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const name = textOrEmpty(raw.name);
  const nextBillingDate = textOrEmpty(raw.nextBillingDate);
  const daysRemaining = finiteNumber(raw.daysRemaining);
  if (!name || !nextBillingDate || daysRemaining === null) return null;

  return {
    name,
    nextBillingDate,
    daysRemaining,
    amount: finiteNumber(raw.amount),
    currency: textOrEmpty(raw.currency) || 'CNY',
    category: textOrEmpty(raw.category),
    renewalPolicy: textOrEmpty(raw.renewalPolicy),
    calendarType: textOrEmpty(raw.calendarType) || 'solar',
    intervalValue: finiteNumber(raw.intervalValue) ?? 0,
    intervalUnit: textOrEmpty(raw.intervalUnit),
    notes: textOrEmpty(raw.notes),
  };
}

function readSubscriptions(metadata: Record<string, unknown> | undefined): EmailSubscription[] | null {
  if (!metadata) return null;
  if (Array.isArray(metadata.subscriptions)) {
    const list = metadata.subscriptions.map(readSubscription);
    if (list.length > 0 && list.every((item): item is EmailSubscription => item !== null)) return list;
    return null;
  }
  const single = readSubscription(metadata);
  return single ? [single] : null;
}

function formatMoney(amount: number | null, currency: string): string {
  if (amount === null) return '—';
  const code = currency.toUpperCase();
  const zeroDecimal = code === 'JPY' || code === 'KRW';
  const number = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: zeroDecimal ? 0 : 2,
    maximumFractionDigits: zeroDecimal ? 0 : 2,
  }).format(amount);
  const symbol = lookup(CURRENCY_SYMBOLS, code);
  return symbol ? `${symbol}${number}` : `${code} ${number}`;
}

function formatInterval(value: number, unit: string): string {
  if (value <= 0) return '';
  if (unit === 'day') {
    if (value === 1) return '每天';
    if (value === 7) return '每周';
    return `每 ${value} 天`;
  }
  if (unit === 'month') {
    if (value === 1) return '每月';
    if (value === 3) return '每季度';
    return `每 ${value} 个月`;
  }
  if (unit === 'year') {
    if (value === 1) return '每年';
    return `每 ${value} 年`;
  }
  return '';
}

function formatAmountText(sub: EmailSubscription): string | null {
  if (sub.amount === null) return null;
  const money = formatMoney(sub.amount, sub.currency);
  const interval = formatInterval(sub.intervalValue, sub.intervalUnit);
  return interval ? `${money} / ${interval}` : money;
}

function statusText(daysRemaining: number): string {
  if (daysRemaining < 0) return `已逾期 ${Math.abs(daysRemaining)} 天`;
  if (daysRemaining === 0) return '今天到期';
  return `还有 ${daysRemaining} 天`;
}

function statusTone(daysRemaining: number): (typeof STATUS_TONES)[keyof typeof STATUS_TONES] {
  if (daysRemaining < 0) return STATUS_TONES.danger;
  if (daysRemaining === 0) return STATUS_TONES.warn;
  return STATUS_TONES.ok;
}

function spacer(height: number): string {
  return `<p style="height:${height}px;line-height:${height}px;max-height:${height}px;margin:0;padding:0;font-size:1px;">&nbsp;</p>`;
}

function divider(): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid ${HAIRLINE};font-size:1px;line-height:1px;">&nbsp;</td></tr></table>`;
}

function detailRow(label: string, valueHtml: string, isLast: boolean): string {
  const border = isLast ? '' : `border-bottom:1px solid ${ROW_HAIRLINE};`;
  return `<tr>
    <td class="email-detail-label" style="width:104px;padding:8px 0;${border}color:${MUTED};font-size:14px;line-height:1.55;vertical-align:top;">${escapeHtml(label)}</td>
    <td class="email-detail-value" style="padding:8px 0;${border}color:${INK};font-size:15px;line-height:1.55;vertical-align:top;word-break:break-word;overflow-wrap:anywhere;">${valueHtml}</td>
  </tr>`;
}

function renderSubscriptionCard(sub: EmailSubscription): string {
  const tone = statusTone(sub.daysRemaining);
  const pill = `<span class="email-pill" style="display:inline-block;background-color:${tone.bg};color:${tone.color};font-size:12.5px;font-weight:600;line-height:1;padding:5px 10px;border-radius:999px;white-space:nowrap;">${escapeHtml(statusText(sub.daysRemaining))}</span>`;

  const rows: Array<{ label: string; html: string }> = [];
  rows.push({ label: '下次账单日', html: `<strong style="font-weight:600;">${escapeHtml(sub.nextBillingDate)}</strong>` });

  const amount = formatAmountText(sub);
  if (amount) rows.push({ label: '金额', html: escapeHtml(amount) });
  if (sub.renewalPolicy) rows.push({ label: '续订策略', html: escapeHtml(lookup(POLICY_LABELS, sub.renewalPolicy) ?? sub.renewalPolicy) });
  if (sub.category) rows.push({ label: '分类', html: escapeHtml(lookup(CATEGORY_LABELS, sub.category) ?? sub.category) });
  if (sub.calendarType === 'lunar') {
    try {
      const lunar = solarToLunar(sub.nextBillingDate);
      if (lunar) rows.push({ label: '农历日期', html: escapeHtml(lunar.fullStr) });
    } catch {
      // Corrupt legacy data should not stop the rest of the email from rendering.
    }
  }
  if (sub.notes) {
    rows.push({
      label: '备注',
      html: escapeHtml(sub.notes).replace(/\r?\n/g, '<br>'),
    });
  }

  const details = rows
    .map((row, index) => detailRow(row.label, row.html, index === rows.length - 1))
    .join('\n');

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
  <tr>
    <td class="email-sub-name" style="padding:0;vertical-align:middle;color:${INK};font-size:20px;font-weight:600;line-height:1.35;word-break:break-word;">${escapeHtml(sub.name)}</td>
    <td align="right" style="padding:0 0 0 12px;vertical-align:middle;white-space:nowrap;">${pill}</td>
  </tr>
</table>
${spacer(8)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
${details}
</table>`;
}

function paragraphs(body: string): string {
  return body
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(
      (part) =>
        `<p class="email-paragraph" style="margin:0;color:${INK};font-size:16px;line-height:1.7;word-break:break-word;overflow-wrap:anywhere;">${escapeHtml(part).replace(/\n/g, '<br>')}</p>`,
    )
    .join(spacer(14));
}

/** Render the HTML email body (called by the Resend adapter and unit tests). */
export function renderEmailHtml(message: NotificationMessage): string {
  const metadata = message.metadata;
  const subscriptions = readSubscriptions(metadata);
  const isSample = metadata?.sample === true;
  const isGeneric = subscriptions === null;

  const heading = isGeneric
    ? message.title
    : isSample
      ? '邮件测试 · 示例订阅'
      : '订阅提醒';
  const intro = isGeneric
    ? ''
    : isSample
      ? `<p class="email-intro" style="margin:0;color:#5F646A;font-size:15px;line-height:1.65;">以下是示例订阅，用于预览真实提醒邮件的样式。测试配置成功后，提醒会按当前订阅数据发送。</p>${spacer(18)}`
      : `<p class="email-intro" style="margin:0;color:#5F646A;font-size:15px;line-height:1.65;">以下订阅即将到期或已过期，请及时处理续费或取消。</p>${spacer(18)}`;

  const cards = subscriptions
    ? subscriptions
        .map((sub, index) => `${index > 0 ? `${spacer(22)}${divider()}${spacer(22)}` : ''}${renderSubscriptionCard(sub)}`)
        .join('\n')
    : paragraphs(message.body);

  const footerNote = isGeneric && !message.body
    ? '此邮件由 SubsTracker 自动发送。'
    : '此邮件由 SubsTracker 自动发送，请勿直接回复。';

  const preheaderText = message.title;

  return `<!doctype html>
<html lang="zh-CN" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(message.title)}</title>
<style>
  html, body { margin:0 !important; padding:0 !important; width:100% !important; }
  * { -ms-text-size-adjust:100%; -webkit-text-size-adjust:100%; }
  table, td { mso-table-lspace:0pt !important; mso-table-rspace:0pt !important; }
  @media only screen and (max-width:640px) {
    .email-shell { padding:16px 10px 20px !important; }
    .email-pad { padding:26px 20px 24px !important; }
    .container { width:100% !important; }
    .email-heading { font-size:27px !important; line-height:1.25 !important; }
    .email-sub-name { font-size:21px !important; }
    .email-intro { font-size:17px !important; line-height:1.6 !important; }
    .email-detail-label { font-size:16px !important; line-height:1.55 !important; padding-top:10px !important; padding-bottom:10px !important; }
    .email-detail-value { font-size:17px !important; line-height:1.55 !important; padding-top:10px !important; padding-bottom:10px !important; }
    .email-pill { font-size:13px !important; padding:6px 11px !important; }
    .email-paragraph { font-size:17px !important; line-height:1.68 !important; }
    .email-footer { font-size:13.5px !important; line-height:1.6 !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:${PAGE};">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheaderText)}&#847;&nbsp;&#847;&nbsp;&#847;&nbsp;&#847;&nbsp;&#847;&nbsp;&#847;&nbsp;&#847;&nbsp;&#847;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F5F5F3" style="background-color:${PAGE};">
<tr><td align="center" class="email-shell" style="padding:32px 12px;">
<table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF" style="width:600px;max-width:100%;background-color:#ffffff;border:1px solid ${HAIRLINE};border-radius:14px;font-family:${FONT};">
<tr><td class="email-pad" style="padding:32px 36px 30px 36px;vertical-align:top;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td style="color:${MUTED};font-size:12px;font-weight:600;letter-spacing:1.2px;line-height:1.4;text-transform:uppercase;">SubsTracker</td>
    <td align="right" style="color:${MUTED};font-size:12px;line-height:1.4;">订阅管理</td>
  </tr></table>
  ${spacer(20)}
  <h1 class="email-heading" style="margin:0;color:${INK};font-size:26px;font-weight:700;line-height:1.3;letter-spacing:-0.01em;">${escapeHtml(heading)}</h1>
  ${spacer(10)}
  ${intro}${cards}
  ${spacer(26)}
  ${divider()}
  ${spacer(14)}
  <p class="email-footer" style="margin:0;color:${MUTED};font-size:13px;line-height:1.65;text-align:center;">${escapeHtml(footerNote)}</p>
  <p class="email-footer" style="margin:4px 0 0;color:${MUTED};font-size:13px;line-height:1.65;text-align:center;">你可以在 <strong style="color:#5F646A;font-weight:600;">设置 → 通知渠道</strong> 调整或关闭提醒。</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** Plain-text fallback matching the structured HTML content. */
export function renderEmailText(message: NotificationMessage): string {
  const subscriptions = readSubscriptions(message.metadata);
  if (!subscriptions) return message.body;

  const lines: string[] = [];
  lines.push(message.metadata?.sample === true ? '邮件测试 · 示例订阅' : '订阅提醒');
  if (message.metadata?.sample === true) {
    lines.push('以下是示例订阅，用于预览真实提醒邮件的样式。');
  } else {
    lines.push('以下订阅即将到期或已过期，请及时处理续费或取消。');
  }
  lines.push('');

  for (const sub of subscriptions) {
    lines.push(`${sub.name} — ${statusText(sub.daysRemaining)}`);
    lines.push(`下次账单日：${sub.nextBillingDate}`);
    const amount = formatAmountText(sub);
    if (amount) lines.push(`金额：${amount}`);
    if (sub.renewalPolicy) lines.push(`续订策略：${lookup(POLICY_LABELS, sub.renewalPolicy) ?? sub.renewalPolicy}`);
    if (sub.category) lines.push(`分类：${lookup(CATEGORY_LABELS, sub.category) ?? sub.category}`);
    if (sub.calendarType === 'lunar') {
      try {
        const lunar = solarToLunar(sub.nextBillingDate);
        if (lunar) lines.push(`农历日期：${lunar.fullStr}`);
      } catch {
        // ignore invalid legacy dates in the text fallback too
      }
    }
    if (sub.notes) lines.push(`备注：${sub.notes}`);
    lines.push('');
  }

  lines.push('此邮件由 SubsTracker 自动发送，请勿直接回复。');
  return lines.join('\n');
}

/** Build the sample reminder shown by the Resend channel's "Send test" action. */
export function buildResendTestMessage(
  now = new Date(),
  timezone = 'Asia/Shanghai',
): NotificationMessage {
  const today = todayYmd(now, timezone);
  const ymd = (offsetDays: number): string => addDaysYmd(today, offsetDays);

  const subscriptions: EmailSubscription[] = [
    {
      name: '示例 · Netflix',
      nextBillingDate: ymd(-2),
      daysRemaining: -2,
      amount: 93,
      currency: 'CNY',
      category: 'Media & Streaming',
      renewalPolicy: 'auto_advance',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      notes: '',
    },
    {
      name: '示例 · iCloud',
      nextBillingDate: ymd(0),
      daysRemaining: 0,
      amount: 68,
      currency: 'CNY',
      category: 'Cloud & Hosting',
      renewalPolicy: 'auto_advance',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      notes: '',
    },
    {
      name: '示例 · Spotify',
      nextBillingDate: ymd(3),
      daysRemaining: 3,
      amount: 58,
      currency: 'CNY',
      category: 'Media & Streaming',
      renewalPolicy: 'manual_renew',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      notes: '',
    },
  ];

  return {
    title: '[SubsTracker] 测试通知（示例数据）',
    body: '这是来自 SubsTracker 邮件渠道的测试通知，包含示例订阅数据。',
    metadata: { type: 'channel_test', channelId: 'resend', sample: true, subscriptions },
  };
}
