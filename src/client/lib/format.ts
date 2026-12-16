import { SUPPORTED_CURRENCIES } from '@/domain/currency';
import { formatYmd } from '@/domain/time';
import type { CalendarType, IntervalUnit, RenewalPolicy, SubscriptionStatus, YmdString } from '@/domain/types';
import { getLocale, intlLocale, t, type MessageKey } from '@/client/i18n';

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

const DEFAULT_CATEGORY_KEYS: Record<string, MessageKey> = {
  'Cloud & Hosting': 'format.category.cloud',
  'AI & DevTools': 'format.category.ai',
  'Media & Streaming': 'format.category.media',
  Productivity: 'format.category.productivity',
  'Domains & DNS': 'format.category.domains',
  'Telecom & Utility': 'format.category.telecom',
  Membership: 'format.category.membership',
  'Finance & Security': 'format.category.finance',
};

/** Display a built-in category in the active language; custom categories stay verbatim. */
export function formatCategoryLabel(category: string | null | undefined): string {
  const raw = (category ?? '').trim();
  if (!raw) return t('common.uncategorized');
  const key = DEFAULT_CATEGORY_KEYS[raw];
  return key ? t(key) : raw;
}

const DEFAULT_CATEGORY_SHORT_KEYS: Record<string, MessageKey> = {
  'Cloud & Hosting': 'format.categoryShort.cloud',
  'AI & DevTools': 'format.categoryShort.ai',
  'Media & Streaming': 'format.categoryShort.media',
  Productivity: 'format.categoryShort.productivity',
  'Domains & DNS': 'format.categoryShort.domains',
  'Telecom & Utility': 'format.categoryShort.telecom',
  Membership: 'format.categoryShort.membership',
  'Finance & Security': 'format.categoryShort.finance',
};

/** Compact category label for tight chart axes (max ~10 Latin chars / 4 CJK chars). */
export function formatCategoryShortLabel(category: string | null | undefined): string {
  const raw = (category ?? '').trim();
  if (!raw) return t('common.uncategorized');
  const key = DEFAULT_CATEGORY_SHORT_KEYS[raw];
  if (key) return t(key);
  const locale = getLocale();
  const max = locale === 'zh' ? 4 : 10;
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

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
  const formatted = amount.toLocaleString(intlLocale(), {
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
  const prefix = calendarType === 'lunar' ? t('format.cycle.lunarPrefix') : '';
  if (intervalUnit === 'day' && intervalValue === 7) return `${prefix}${t('format.cycle.weekly')}`;
  if (intervalUnit === 'month' && intervalValue === 1) return `${prefix}${t('format.cycle.monthly')}`;
  if (intervalUnit === 'month' && intervalValue === 3) return `${prefix}${t('format.cycle.quarterly')}`;
  if (intervalUnit === 'year' && intervalValue === 1) return `${prefix}${t('format.cycle.yearly')}`;
  const unitKey = (
    intervalUnit === 'day'
      ? intervalValue === 1
        ? 'format.unit.day'
        : 'format.unit.days'
      : intervalUnit === 'month'
        ? intervalValue === 1
          ? 'format.unit.month'
          : 'format.unit.months'
        : intervalValue === 1
          ? 'format.unit.year'
          : 'format.unit.years'
  ) satisfies MessageKey;
  return `${prefix}${t('format.cycle.every', { value: intervalValue, unit: t(unitKey) })}`;
}

export function formatPolicyLabel(policy: RenewalPolicy): string {
  switch (policy) {
    case 'auto_advance':
      return t('format.policy.auto_advance');
    case 'manual_renew':
      return t('format.policy.manual_renew');
    case 'reset_on_pay':
      return t('format.policy.reset_on_pay');
  }
}

export function formatStatusLabel(status: SubscriptionStatus): string {
  switch (status) {
    case 'active':
      return t('format.status.active');
    case 'paused':
      return t('format.status.paused');
    case 'canceled':
      return t('format.status.canceled');
  }
}

export function formatDaysRemaining(days: number): string {
  if (days < 0) return t('format.days.overdue', { days: Math.abs(days) });
  if (days === 0) return t('format.days.today');
  if (days === 1) return t('format.days.tomorrow');
  return t('format.days.left', { days });
}

export function formatPaymentKind(kind: string): string {
  if (kind === 'initial') return t('format.paymentKind.initial');
  if (kind === 'manual') return t('format.paymentKind.manual');
  if (kind === 'auto') return t('format.paymentKind.auto');
  return kind;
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

export function formatIsoShort(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const opts: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  };
  if (timeZone) {
    try {
      return d.toLocaleString(intlLocale(), { ...opts, timeZone });
    } catch {
      // Fall back to browser default timezone when an invalid IANA zone is stored.
    }
  }
  return d.toLocaleString(intlLocale(), opts);
}

/** Short date used by the subscription table and payment history. */
export function formatDateShort(ymd: string | null | undefined): string {
  if (!ymd) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return ymd;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (getLocale() === 'zh') {
    return d.toLocaleDateString('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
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
