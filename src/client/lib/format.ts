import { SUPPORTED_CURRENCIES } from '@/domain/currency';
import { formatYmd } from '@/domain/time';
import type { CalendarType, IntervalUnit, RenewalPolicy, SubscriptionStatus, YmdString } from '@/domain/types';

export const CURRENCY_OPTIONS = SUPPORTED_CURRENCIES.map((c) => ({
  value: c,
  label: c,
}));

export const COMMON_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Asia/Hong_Kong',
  'Asia/Taipei',
  'Asia/Singapore',
  'Asia/Seoul',
  'America/New_York',
  'America/Los_Angeles',
  'America/Chicago',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Australia/Sydney',
  'UTC',
] as const;

export const DEFAULT_CATEGORIES = [
  'Cloud & Hosting',
  'AI & DevTools',
  'Media & Streaming',
  'Productivity',
  'Domains & DNS',
  'Telecom & Utility',
  'Membership',
  'Finance & Security',
];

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

export function formatMoney(amount: number | null | undefined, currency = 'CNY'): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return '—';
  }
  const code = currency.toUpperCase();
  const sym = CURRENCY_SYMBOLS[code] ?? `${code} `;
  const zeroDecimal = code === 'JPY' || code === 'KRW';
  const formatted = amount.toLocaleString('en-US', {
    minimumFractionDigits: zeroDecimal ? 0 : 2,
    maximumFractionDigits: zeroDecimal ? 0 : 2,
  });
  return `${sym}${formatted}`;
}

export function formatCycle(
  intervalValue: number,
  intervalUnit: IntervalUnit,
  calendarType: CalendarType = 'solar',
): string {
  const prefix = calendarType === 'lunar' ? 'Lunar · ' : '';
  if (intervalUnit === 'day' && intervalValue === 7) return `${prefix}Weekly`;
  if (intervalUnit === 'month' && intervalValue === 1) return `${prefix}Monthly`;
  if (intervalUnit === 'month' && intervalValue === 3) return `${prefix}Quarterly`;
  if (intervalUnit === 'year' && intervalValue === 1) return `${prefix}Yearly`;
  const unitLabel = intervalValue === 1 ? intervalUnit : `${intervalUnit}s`;
  return `${prefix}Every ${intervalValue} ${unitLabel}`;
}

export function formatPolicyLabel(policy: RenewalPolicy): string {
  switch (policy) {
    case 'auto_advance':
      return 'Auto-advance';
    case 'manual_renew':
      return 'Manual';
    case 'reset_on_pay':
      return 'Reset on pay';
  }
}

export function formatStatusLabel(status: SubscriptionStatus): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'paused':
      return 'Paused';
    case 'canceled':
      return 'Canceled';
  }
}

export function formatDaysRemaining(days: number): string {
  if (days < 0) return `${Math.abs(days)}d overdue`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'Tomorrow';
  return `${days}d left`;
}

export function ymdToLocalDate(ymd: YmdString | null | undefined): Date | null {
  if (!ymd) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function localDateToYmd(date: Date | null | undefined): YmdString {
  if (!date || Number.isNaN(date.getTime())) {
    const now = new Date();
    return formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }
  return formatYmd(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

export function todayLocalYmd(): YmdString {
  const now = new Date();
  return formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function escapeHtml(str: string): string {
  return str.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#39;';
      default:
        return ch;
    }
  });
}
