import type { IsoTimestamp, YmdString } from './types';

const YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isLeapSolarYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInSolarMonth(year: number, month: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Invalid solar year/month: ${year}-${month}`);
  }
  switch (month) {
    case 2:
      return isLeapSolarYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function isValidYmd(value: string): boolean {
  const match = YMD_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInSolarMonth(year, month);
}

export function isValidIsoTimestamp(value: unknown): value is IsoTimestamp {
  if (typeof value !== 'string') return false;
  const match = ISO_TIMESTAMP_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > daysInSolarMonth(year, month)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  return Number.isFinite(Date.parse(value));
}

export function parseYmd(ymd: YmdString): { year: number; month: number; day: number } {
  const match = YMD_REGEX.exec(ymd);
  if (!match) {
    throw new RangeError(`Invalid YYYY-MM-DD date string: "${ymd}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInSolarMonth(year, month)) {
    throw new RangeError(`Calendar date out of range: "${ymd}"`);
  }
  return { year, month, day };
}

export function formatYmd(year: number, month: number, day: number): YmdString {
  if (
    !Number.isInteger(year) ||
    year < 0 ||
    year > 9999 ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > daysInSolarMonth(year, month)
  ) {
    throw new RangeError(`Invalid calendar date parts: ${year}-${month}-${day}`);
  }
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function ymdToEpochDays(ymd: YmdString): number {
  const { year, month, day } = parseYmd(ymd);
  // Date.UTC maps years 0..99 to 1900..1999, so set the full year explicitly.
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return Math.floor(date.getTime() / MS_PER_DAY);
}

export function epochDaysToYmd(epochDays: number): YmdString {
  if (!Number.isInteger(epochDays)) {
    throw new RangeError(`epochDays must be an integer: ${epochDays}`);
  }
  const d = new Date(epochDays * MS_PER_DAY);
  return formatYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Signed calendar day difference: toYmd - fromYmd.
 * Positive when toYmd is in the future relative to fromYmd; 0 on same day; negative when overdue.
 */
export function diffCalendarDays(fromYmd: YmdString, toYmd: YmdString): number {
  return ymdToEpochDays(toYmd) - ymdToEpochDays(fromYmd);
}

export function addDaysYmd(ymd: YmdString, days: number): YmdString {
  if (!Number.isInteger(days)) {
    throw new RangeError(`days must be an integer: ${days}`);
  }
  return epochDaysToYmd(ymdToEpochDays(ymd) + days);
}

export function isValidTimezone(timezone: string): boolean {
  if (!timezone || typeof timezone !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  ymd: YmdString;
}

export function getZonedDateParts(now: Date, timezone: string): ZonedDateParts {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new RangeError('Invalid Date instance');
  }
  if (!isValidTimezone(timezone)) {
    throw new RangeError(`Invalid IANA timezone: "${timezone}"`);
  }
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(now);
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    ymd: formatYmd(year, month, day),
  };
}

export function todayYmd(now: Date, timezone: string): YmdString {
  return getZonedDateParts(now, timezone).ymd;
}

export function localHourInTimezone(now: Date, timezone: string): number {
  return getZonedDateParts(now, timezone).hour;
}

export function localYearMonthInTimezone(
  instant: Date | IsoTimestamp,
  timezone: string,
): { year: number; month: number; ymd: YmdString } {
  const date = instant instanceof Date ? instant : new Date(instant);
  const parts = getZonedDateParts(date, timezone);
  return { year: parts.year, month: parts.month, ymd: parts.ymd };
}

/**
 * Converts a civil date (YYYY-MM-DD) to the UTC instant of local noon (12:00:00) on that date
 * in the given IANA timezone. Used to persist date-only user input (e.g. payment paidAt) so that
 * mapping the stored instant back through the same timezone always yields the intended local date,
 * regardless of DST transitions near midnight.
 */
export function localNoonIsoForYmd(ymd: YmdString, timezone: string): IsoTimestamp {
  const { year, month, day } = parseYmd(ymd);
  if (!isValidTimezone(timezone)) {
    throw new RangeError(`Invalid IANA timezone: "${timezone}"`);
  }
  const targetAsUtc = Date.UTC(year, month - 1, day, 12, 0, 0);
  let ts = targetAsUtc;
  for (let i = 0; i < 4; i++) {
    const parts = getZonedDateParts(new Date(ts), timezone);
    const localAsUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    const diff = targetAsUtc - localAsUtc;
    if (diff === 0) break;
    ts += diff;
  }
  return new Date(ts).toISOString();
}
