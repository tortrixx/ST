import { expiryState } from '../../domain/expiry';
import { addDaysYmd, getZonedDateParts, isValidTimezone, solarToLunar, todayYmd } from '../../domain/index';
import type { NotificationMessage } from './channel';

/** Inline, asset-free Resend templates. Escape all dynamic text at render time. */

const INK = '#1F2225';
const MUTED = '#666C73';
const HAIRLINE = '#E8E8E6';
const DEFAULT_TIMEZONE = 'Asia/Shanghai';
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

const STATUS_TONES = {
  later: { bg: '#EFF1F4', color: '#555D67' },
  upcoming: { bg: '#E6FAF3', color: '#107655' },
  today: { bg: '#FFF3D6', color: '#8A6100' },
  overdue: { bg: '#FDECEA', color: '#B3261E' },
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
  if (daysRemaining < 0) return `已过期 ${Math.abs(daysRemaining)} 天`;
  if (daysRemaining === 0) return '今天到期';
  return `${daysRemaining} 天后到期`;
}

function spacer(height: number): string {
  return `<p style="height:${height}px;line-height:${height}px;max-height:${height}px;margin:0;padding:0;font-size:1px;">&nbsp;</p>`;
}

function hairline(): string {
  return `<p style="border-bottom:1px solid ${HAIRLINE};height:1px;line-height:1px;margin:0;padding:0;font-size:1px;">&nbsp;</p>`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function resolveTimezone(rawTimezone: unknown): string {
  const tz = textOrEmpty(rawTimezone);
  return tz && isValidTimezone(tz) ? tz : DEFAULT_TIMEZONE;
}

function resolveSentDate(rawSentAt: unknown): Date {
  const value = textOrEmpty(rawSentAt);
  if (!value) return new Date();
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : new Date();
}

function formatTimezoneDisplay(timezone: string, at: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'shortOffset',
    }).formatToParts(at);
    const offset = parts.find((part) => part.type === 'timeZoneName')?.value;
    if (!offset) return timezone;
    const normalized =
      offset === 'GMT' || offset === 'UTC' ? 'UTC+0' : offset.replace(/^GMT/, 'UTC');
    return `${timezone} (${normalized})`;
  } catch {
    return timezone;
  }
}

function resolveSendTimeMeta(metadata: Record<string, unknown> | undefined): {
  sentAtText: string;
  tzDisplay: string;
} {
  const timezone = resolveTimezone(metadata?.timezone);
  const sentDate = resolveSentDate(metadata?.sentAt);
  const parts = getZonedDateParts(sentDate, timezone);
  const sentAtText = `${parts.ymd} ${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;
  const tzDisplay = formatTimezoneDisplay(timezone, sentDate);
  return { sentAtText, tzDisplay };
}

interface DetailRowData {
  label: string;
  value: string;
  primary?: boolean;
  multiline?: boolean;
}

function buildSubscriptionRows(sub: EmailSubscription): DetailRowData[] {
  const rows: DetailRowData[] = [
    { label: '到期日期', value: sub.nextBillingDate, primary: true },
  ];

  const amount = formatAmountText(sub);
  if (amount) rows.push({ label: '金额', value: amount, primary: true });

  if (sub.calendarType === 'lunar') {
    try {
      const lunar = solarToLunar(sub.nextBillingDate);
      if (lunar) rows.push({ label: '农历日期', value: lunar.fullStr });
    } catch {
      // Corrupt legacy data should not stop the rest of the email from rendering.
    }
  }

  if (sub.renewalPolicy) {
    rows.push({
      label: '续订策略',
      value: lookup(POLICY_LABELS, sub.renewalPolicy) ?? sub.renewalPolicy,
    });
  }

  if (sub.category) {
    rows.push({
      label: '分类',
      value: lookup(CATEGORY_LABELS, sub.category) ?? sub.category,
    });
  }

  if (sub.notes) {
    rows.push({ label: '备注', value: sub.notes, multiline: true });
  }

  return rows;
}

function renderSubscriptionCard(sub: EmailSubscription): string {
  const tone = STATUS_TONES[expiryState(sub.daysRemaining)];
  const rows = buildSubscriptionRows(sub);
  const facts = rows.filter((row) => row.primary).map((row) => `
    <td style="vertical-align:top;padding:0 8px 0 0;overflow-wrap:anywhere;word-break:break-word;">
      <div style="font-size:13px;line-height:20px;color:${MUTED};">${escapeHtml(row.label)}</div>
      <strong style="color:${INK};font-size:16px;line-height:26px;font-weight:600;">${escapeHtml(row.value)}</strong>
    </td>`).join('');

  const details = rows.filter((row) => !row.primary).map((row) => {
    const value = escapeHtml(row.value);
    return `<tr>
      <td class="email-detail-label" style="width:88px;padding:3px 0;color:${MUTED};font-size:14px;line-height:23px;vertical-align:top;">${escapeHtml(row.label)}</td>
      <td class="email-detail-value" style="padding:3px 0;color:${INK};font-size:15px;line-height:23px;word-break:break-word;overflow-wrap:anywhere;">${row.multiline ? value.replace(/\r?\n/g, '<br>') : value}</td>
    </tr>`;
  }).join('');

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
  <tr>
    <td class="email-sub-name" style="color:${INK};font-size:19px;font-weight:700;line-height:1.4;vertical-align:middle;word-break:break-word;overflow-wrap:anywhere;">${escapeHtml(sub.name)}</td>
    <td align="right" style="padding-left:10px;vertical-align:middle;width:1%;white-space:nowrap;">
      <span class="email-pill" style="display:inline-block;background-color:${tone.bg};color:${tone.color};font-size:13px;font-weight:600;line-height:20px;padding:3px 11px;border-radius:999px;">${escapeHtml(statusText(sub.daysRemaining))}</span>
    </td>
  </tr>
</table>
${spacer(14)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">
  <tr>${facts}</tr>
</table>
${details ? `${spacer(10)}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;">${details}</table>` : ''}`;
}

function paragraphs(body: string): string {
  return body
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(
      (part) =>
        `<p class="email-paragraph" style="color:${INK};display:block;font-size:17px;line-height:1.5;margin:0;padding:0;word-break:break-word;overflow-wrap:anywhere;">${escapeHtml(part).replace(/\n/g, '<br>')}</p>`,
    )
    .join(spacer(14));
}

const SAMPLE_INTRO =
  '以下是示例订阅，用于预览真实提醒邮件的样式。测试配置成功后，提醒将按实际订阅数据发送。';
const REMINDER_INTRO = '以下订阅即将到期或已经过期，请及时处理续费或取消。';
const PREHEADER_PADDING = '&#847;&nbsp;'.repeat(30);

function reminderIntro(subscriptions: EmailSubscription[], sample: boolean): string {
  if (sample) return SAMPLE_INTRO;
  if (subscriptions.length !== 1) return REMINDER_INTRO;
  return subscriptions[0].daysRemaining < 0
    ? '请确认是否已续费，并更新订阅记录。'
    : '请核对到期日期和续订安排。';
}

function reminderHeading(message: NotificationMessage, single: boolean): string {
  if (message.metadata?.sample === true) return '订阅提醒预览';
  return single && textOrEmpty(message.metadata?.ruleKey) ? '订阅到期提醒' : message.title;
}

/** Render the HTML email body (called by the Resend adapter and unit tests). */
export function renderEmailHtml(message: NotificationMessage): string {
  const metadata = message.metadata;
  const subscriptions = readSubscriptions(metadata);
  const isSample = subscriptions !== null && metadata?.sample === true;
  const isGeneric = subscriptions === null;

  const single = subscriptions?.length === 1 ? subscriptions[0] : null;
  const scheduled = single && textOrEmpty(metadata?.ruleKey);
  const heading = isGeneric ? message.title : reminderHeading(message, !!single);
  const intro = isGeneric
    ? ''
    : `<p class="email-intro" style="color:#5F646A;display:block;font-size:17px;line-height:1.5;margin:0;padding:0;">${escapeHtml(reminderIntro(subscriptions, isSample))}</p>${spacer(24)}`;

  const bodyHtml = subscriptions
    ? subscriptions
        .map(
          (sub, index) =>
            `${index > 0 ? `${spacer(26)}${hairline()}${spacer(24)}` : ''}${renderSubscriptionCard(sub)}`,
        )
        .join('\n')
    : paragraphs(message.body);

  const footerNote = isGeneric
    ? '此邮件由 SubsTracker 自动发送，请勿直接回复。'
    : '此邮件由 SubsTracker 自动发送，请及时处理相关订阅事务。';

  const { sentAtText, tzDisplay } = resolveSendTimeMeta(metadata);

  const firstSub = subscriptions?.[0];
  let preheaderText = message.title;
  if (scheduled && single) {
    // Keep amounts and notes out of inbox and lock-screen previews.
    preheaderText = `${statusText(single.daysRemaining)} · ${single.nextBillingDate}`;
  } else if (firstSub && !message.title.startsWith(firstSub.name)) {
    preheaderText += `：${firstSub.name} — ${statusText(firstSub.daysRemaining)}`;
  }

  return `<!DOCTYPE html>
<html lang="zh-CN" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(message.title)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings xmlns:o="urn:schemas-microsoft-com:office:office"><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
  html, body { margin:0 !important; padding:0 !important; height:100% !important; width:100% !important; }
  * { -ms-text-size-adjust:100%; -webkit-text-size-adjust:100%; }
  table, td { mso-table-lspace:0pt !important; mso-table-rspace:0pt !important; }
  @media only screen and (max-width:680px) {
    .container { width:100% !important; max-width:100% !important; }
    .content-pad { padding:24px 20px 24px 20px !important; }
    .title { font-size:22px !important; }
    .email-sub-name { font-size:17px !important; }
    .email-detail-label { width:78px !important; font-size:13.5px !important; }
    .email-detail-value { font-size:15px !important; }
    .email-intro { font-size:15px !important; }
    .email-paragraph { font-size:15.5px !important; }
    .email-footer { font-size:12.5px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;word-spacing:normal;background-color:#ffffff;">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheaderText)}${PREHEADER_PADDING}</div>
<center>
<!--[if mso]><table role="presentation" width="640" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" class="container" align="center" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:640px;margin:0 auto;background-color:#ffffff;font-family:${FONT};">
<tr>
<td class="content-pad" style="text-align:left;padding:36px 32px 28px 32px;vertical-align:top;">
  <p class="email-eyebrow" style="color:${INK};display:block;font-size:13px;font-weight:600;letter-spacing:0.3px;line-height:1.4;margin:0;padding:0;">SubsTracker · 订阅管理</p>
  ${spacer(14)}
  <p class="title" style="color:${INK};display:block;font-size:24px;font-weight:700;line-height:1.25;margin:0;padding:0;word-break:break-word;overflow-wrap:anywhere;">${escapeHtml(heading)}</p>
  ${spacer(20)}
  ${hairline()}
  ${spacer(20)}
  ${intro}
  ${bodyHtml}
  ${spacer(32)}
  ${hairline()}
  ${spacer(16)}
  <p class="email-footer" style="color:${MUTED};display:block;font-size:13px;line-height:1.6;margin:0;padding:0;text-align:left;">${escapeHtml(footerNote)}</p>
  <p class="email-footer" style="color:${MUTED};display:block;font-size:13px;line-height:1.6;margin:4px 0 0;padding:0;text-align:left;text-wrap:balance;overflow-wrap:anywhere;">发送时间: ${escapeHtml(sentAtText)} &nbsp;|&nbsp; 当前时区: ${escapeHtml(tzDisplay)}</p>
</td>
</tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</center>
</body>
</html>`;
}

/** Plain-text fallback matching the structured HTML content. */
export function renderEmailText(message: NotificationMessage): string {
  const subscriptions = readSubscriptions(message.metadata);
  if (!subscriptions) return message.body;

  const lines: string[] = [];
  lines.push(reminderHeading(message, subscriptions.length === 1));
  lines.push(reminderIntro(subscriptions, message.metadata?.sample === true));
  lines.push('');

  for (const sub of subscriptions) {
    lines.push(`${sub.name} — ${statusText(sub.daysRemaining)}`);
    for (const row of buildSubscriptionRows(sub)) {
      lines.push(`${row.label}：${row.value}`);
    }
    lines.push('');
  }

  const { sentAtText, tzDisplay } = resolveSendTimeMeta(message.metadata);
  lines.push(message.metadata?.sample === true ? message.title : '此邮件由 SubsTracker 自动发送，请及时处理相关订阅事务。');
  lines.push(`发送时间: ${sentAtText} | 当前时区: ${tzDisplay}`);
  return lines.join('\n');
}

/** Build the sample reminder shown by the Resend channel's "Send test" action. */
export function buildResendTestMessage(
  now = new Date(),
  timezone = DEFAULT_TIMEZONE,
): NotificationMessage {
  const tz = resolveTimezone(timezone);
  const today = todayYmd(now, tz);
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
    title: '订阅管理 - 测试通知（示例数据）',
    body: '这是来自 SubsTracker 邮件渠道的测试通知，包含示例订阅数据。',
    metadata: {
      type: 'channel_test',
      channelId: 'resend',
      sample: true,
      timezone: tz,
      sentAt: now.toISOString(),
      subscriptions,
    },
  };
}
