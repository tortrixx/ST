import { addLunarPeriod, lunarToSolar, solarToLunar } from './lunar';
import { addDaysYmd, daysInSolarMonth, diffCalendarDays, formatYmd, isValidYmd, parseYmd } from './time';
import type {
  AutoAdvancePaymentDraft,
  BillingSchedule,
  CatchUpAutoAdvanceResult,
  CyclePreset,
  IntervalUnit,
  RenewSubscriptionOptions,
  RenewSubscriptionResult,
  Subscription,
  YmdString,
} from './types';

export const MIN_INTERVAL_VALUE = 1;
export const MAX_INTERVAL_VALUE = 1000;
export const MAX_RENEW_CYCLES = 120;
export const MAX_CATCHUP_CYCLES_SOLAR = 120;
export const MAX_CATCHUP_CYCLES_LUNAR = 60;
export const MIN_SUPPORTED_YMD = '1900-01-01';
export const MAX_SUPPORTED_YMD = '2100-12-31';

/** Solar/civil dates accepted by write APIs and restore validation (1900-01-01 .. 2100-12-31). */
export function isSupportedSolarYmd(ymd: YmdString): boolean {
  return isValidYmd(ymd) && ymd >= MIN_SUPPORTED_YMD && ymd <= MAX_SUPPORTED_YMD;
}

/** Solar dates that can be converted into the supported 1900-2100 lunar table. */
export function isSupportedLunarYmd(ymd: YmdString): boolean {
  return isValidYmd(ymd) && solarToLunar(ymd) !== null;
}

export const CYCLE_PRESETS: Record<
  Exclude<CyclePreset, 'custom'>,
  { intervalValue: number; intervalUnit: IntervalUnit }
> = {
  weekly: { intervalValue: 7, intervalUnit: 'day' },
  monthly: { intervalValue: 1, intervalUnit: 'month' },
  quarterly: { intervalValue: 3, intervalUnit: 'month' },
  yearly: { intervalValue: 1, intervalUnit: 'year' },
};

export function presetToSchedule(preset: Exclude<CyclePreset, 'custom'>): {
  intervalValue: number;
  intervalUnit: IntervalUnit;
} {
  return { ...CYCLE_PRESETS[preset] };
}

export function scheduleToPreset(intervalValue: number, intervalUnit: IntervalUnit): CyclePreset {
  if (intervalUnit === 'day' && intervalValue === 7) return 'weekly';
  if (intervalUnit === 'month' && intervalValue === 1) return 'monthly';
  if (intervalUnit === 'month' && intervalValue === 3) return 'quarterly';
  if (intervalUnit === 'year' && intervalValue === 1) return 'yearly';
  return 'custom';
}

export function normalizeBillingSchedule(input: {
  calendarType: BillingSchedule['calendarType'];
  intervalValue: number;
  intervalUnit: IntervalUnit;
  endOfMonth?: boolean;
}): BillingSchedule {
  if (
    !Number.isInteger(input.intervalValue) ||
    input.intervalValue < MIN_INTERVAL_VALUE ||
    input.intervalValue > MAX_INTERVAL_VALUE
  ) {
    throw new RangeError(
      `intervalValue must be an integer between ${MIN_INTERVAL_VALUE} and ${MAX_INTERVAL_VALUE}: ${input.intervalValue}`,
    );
  }
  const endOfMonth =
    input.calendarType === 'solar' && input.intervalUnit === 'month'
      ? Boolean(input.endOfMonth)
      : false;

  return {
    calendarType: input.calendarType,
    intervalValue: input.intervalValue,
    intervalUnit: input.intervalUnit,
    endOfMonth,
  };
}

export function addSolarPeriod(
  ymd: YmdString,
  intervalValue: number,
  intervalUnit: IntervalUnit,
  endOfMonth: boolean,
): YmdString {
  if (!Number.isInteger(intervalValue) || intervalValue < 1) {
    throw new RangeError(`intervalValue must be a positive integer: ${intervalValue}`);
  }
  if (intervalUnit === 'day') {
    return addDaysYmd(ymd, intervalValue);
  }
  const { year, month, day } = parseYmd(ymd);
  if (intervalUnit === 'month') {
    const totalMonths = year * 12 + (month - 1) + intervalValue;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = (totalMonths % 12) + 1;
    const maxDay = daysInSolarMonth(targetYear, targetMonth);
    const targetDay = endOfMonth ? maxDay : Math.min(day, maxDay);
    return formatYmd(targetYear, targetMonth, targetDay);
  }
  // intervalUnit === 'year'
  const targetYear = year + intervalValue;
  const maxDay = daysInSolarMonth(targetYear, month);
  const targetDay = Math.min(day, maxDay);
  return formatYmd(targetYear, month, targetDay);
}

export function advanceBillingDate(
  currentYmd: YmdString,
  schedule: BillingSchedule,
  cycles = 1,
): YmdString {
  if (!isValidYmd(currentYmd)) {
    throw new RangeError(`Invalid YYYY-MM-DD billing date: "${currentYmd}"`);
  }
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > MAX_RENEW_CYCLES) {
    throw new RangeError(`cycles must be an integer between 1 and ${MAX_RENEW_CYCLES}: ${cycles}`);
  }
  const normalized = normalizeBillingSchedule(schedule);
  const totalInterval = normalized.intervalValue * cycles;

  if (normalized.calendarType === 'solar') {
    return addSolarPeriod(
      currentYmd,
      totalInterval,
      normalized.intervalUnit,
      normalized.endOfMonth,
    );
  }

  const lunar = solarToLunar(currentYmd);
  if (!lunar) {
    throw new RangeError(`Solar date outside supported lunar range (1900-2100): "${currentYmd}"`);
  }
  const nextLunar = addLunarPeriod(lunar, totalInterval, normalized.intervalUnit);
  if (!nextLunar) {
    throw new RangeError(`Advanced lunar date outside supported range (1900-2100) from "${currentYmd}"`);
  }
  const nextSolar = lunarToSolar(nextLunar);
  if (!nextSolar) {
    throw new RangeError(`Failed to map lunar date back to solar from "${currentYmd}"`);
  }
  return nextSolar;
}

/**
 * Re-anchors an overdue nextBillingDate forward to the first scheduled cycle date that is on or
 * after `today`, WITHOUT emitting any payment records. Used when a paused/canceled subscription is
 * resumed, or when a subscription is switched to `auto_advance`, so the scheduler does not backfill
 * auto payments for periods during which auto-advance was not in effect.
 */
export function reanchorNextBillingDate(
  currentYmd: YmdString,
  schedule: BillingSchedule,
  today: YmdString,
  maxSteps = 5000,
): YmdString {
  if (!isValidYmd(currentYmd)) {
    throw new RangeError(`Invalid YYYY-MM-DD billing date: "${currentYmd}"`);
  }
  if (!isValidYmd(today)) {
    throw new RangeError(`Invalid YYYY-MM-DD reference date: "${today}"`);
  }
  if (diffCalendarDays(today, currentYmd) >= 0) {
    return currentYmd;
  }
  const normalized = normalizeBillingSchedule(schedule);
  if (normalized.intervalUnit === 'day') {
    const inLunarRange = normalized.calendarType !== 'lunar' || solarToLunar(currentYmd) !== null;
    if (inLunarRange) {
      const diff = diffCalendarDays(currentYmd, today);
      const steps = Math.ceil(diff / normalized.intervalValue);
      const candidate = addDaysYmd(currentYmd, steps * normalized.intervalValue);
      if (normalized.calendarType !== 'lunar' || solarToLunar(candidate) !== null) {
        return candidate;
      }
    }
  }
  let cursor = currentYmd;
  let steps = 0;
  while (diffCalendarDays(today, cursor) < 0 && steps < maxSteps) {
    const next = advanceBillingDate(cursor, normalized, 1);
    if (diffCalendarDays(cursor, next) <= 0) {
      break;
    }
    cursor = next;
    steps += 1;
  }
  return cursor;
}

export function computeDaysRemaining(today: YmdString, nextBillingDate: YmdString): number {
  return diffCalendarDays(today, nextBillingDate);
}

export function catchUpAutoAdvance(
  sub: Pick<
    Subscription,
    | 'status'
    | 'renewalPolicy'
    | 'calendarType'
    | 'intervalValue'
    | 'intervalUnit'
    | 'endOfMonth'
    | 'nextBillingDate'
    | 'amount'
    | 'currency'
    | 'overdueAcknowledgedAt'
  >,
  today: YmdString,
): CatchUpAutoAdvanceResult {
  if (sub.status !== 'active' || sub.renewalPolicy !== 'auto_advance') {
    return {
      nextBillingDate: sub.nextBillingDate,
      overdueAcknowledgedAt: sub.overdueAcknowledgedAt,
      advancedCycles: 0,
      hitCatchupCap: false,
      autoPayments: [],
    };
  }

  // Due day (daysRemaining === 0) is intentionally NOT advanced so due-day offset=0 reminders can fire.
  if (diffCalendarDays(today, sub.nextBillingDate) >= 0) {
    return {
      nextBillingDate: sub.nextBillingDate,
      overdueAcknowledgedAt: sub.overdueAcknowledgedAt,
      advancedCycles: 0,
      hitCatchupCap: false,
      autoPayments: [],
    };
  }

  const maxCycles =
    sub.calendarType === 'lunar' ? MAX_CATCHUP_CYCLES_LUNAR : MAX_CATCHUP_CYCLES_SOLAR;
  const schedule = normalizeBillingSchedule(sub);
  const autoPayments: AutoAdvancePaymentDraft[] = [];

  let cursor = sub.nextBillingDate;
  let advancedCycles = 0;

  while (diffCalendarDays(today, cursor) < 0 && advancedCycles < maxCycles) {
    const next = advanceBillingDate(cursor, schedule, 1);
    if (diffCalendarDays(cursor, next) <= 0) {
      break;
    }
    autoPayments.push({
      kind: 'auto',
      amount: sub.amount,
      currency: sub.currency,
      periodStart: cursor,
      periodEnd: next,
    });
    cursor = next;
    advancedCycles += 1;
  }

  return {
    nextBillingDate: cursor,
    overdueAcknowledgedAt: advancedCycles > 0 ? null : sub.overdueAcknowledgedAt,
    advancedCycles,
    hitCatchupCap: diffCalendarDays(today, cursor) < 0,
    autoPayments,
  };
}

export function renewSubscription(
  sub: Pick<
    Subscription,
    | 'status'
    | 'renewalPolicy'
    | 'calendarType'
    | 'intervalValue'
    | 'intervalUnit'
    | 'endOfMonth'
    | 'nextBillingDate'
    | 'amount'
    | 'currency'
  >,
  options: RenewSubscriptionOptions,
): RenewSubscriptionResult {
  if (sub.status !== 'active') {
    throw new Error(`Cannot renew subscription with status "${sub.status}"; resume it to active first`);
  }
  if (!isValidYmd(options.paidAtYmd)) {
    throw new RangeError(`Invalid paidAtYmd: "${options.paidAtYmd}"`);
  }
  const cycles = options.cycles ?? 1;
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > MAX_RENEW_CYCLES) {
    throw new RangeError(`cycles must be an integer between 1 and ${MAX_RENEW_CYCLES}: ${cycles}`);
  }

  const schedule = normalizeBillingSchedule(sub);
  const periodStart: YmdString =
    sub.renewalPolicy === 'reset_on_pay'
      ? options.paidAtYmd
      : diffCalendarDays(sub.nextBillingDate, options.paidAtYmd) > 0
        ? options.paidAtYmd
        : sub.nextBillingDate;

  const periodEnd = advanceBillingDate(periodStart, schedule, cycles);
  const amount = options.amount !== undefined ? options.amount : sub.amount;

  return {
    nextBillingDate: periodEnd,
    overdueAcknowledgedAt: null,
    payment: {
      kind: 'manual',
      amount,
      currency: sub.currency,
      periodStart,
      periodEnd,
      note: options.note ?? '',
    },
  };
}
