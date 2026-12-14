import { describe, expect, it } from 'vitest';
import {
  addDaysYmd,
  addLunarPeriod,
  diffCalendarDays,
  formatLunarDate,
  formatYmd,
  isValidTimezone,
  isValidYmd,
  leapDays,
  leapMonth,
  localHourInTimezone,
  localYearMonthInTimezone,
  lunarToSolar,
  parseYmd,
  solarToLunar,
  todayYmd,
} from '@/domain';

describe('time helpers (civil YYYY-MM-DD & timezones)', () => {
  it('validates and parses YYYY-MM-DD calendar dates strictly', () => {
    expect(isValidYmd('2024-02-29')).toBe(true);
    expect(isValidYmd('2025-02-29')).toBe(false);
    expect(isValidYmd('2025-04-31')).toBe(false);
    expect(isValidYmd('2025-5-1')).toBe(false);
    expect(parseYmd('2025-03-15')).toEqual({ year: 2025, month: 3, day: 15 });
    expect(formatYmd(2025, 3, 5)).toBe('2025-03-05');
    expect(() => parseYmd('2025-02-29')).toThrow(RangeError);
  });

  it('computes signed calendar day differences and day addition without DST drift', () => {
    expect(diffCalendarDays('2025-03-01', '2025-03-01')).toBe(0);
    expect(diffCalendarDays('2025-03-01', '2025-03-08')).toBe(7);
    expect(diffCalendarDays('2025-03-10', '2025-03-08')).toBe(-2);
    expect(addDaysYmd('2024-02-28', 2)).toBe('2024-03-01');
    expect(addDaysYmd('2025-03-01', -1)).toBe('2025-02-28');
  });

  it('resolves local date and hour accurately across timezones', () => {
    // 2025-03-31T16:30:00Z -> 2025-04-01 00:30 in Asia/Shanghai, 2025-03-31 12:30 in America/New_York
    const instant = new Date('2025-03-31T16:30:00.000Z');
    expect(todayYmd(instant, 'UTC')).toBe('2025-03-31');
    expect(localHourInTimezone(instant, 'UTC')).toBe(16);

    expect(todayYmd(instant, 'Asia/Shanghai')).toBe('2025-04-01');
    expect(localHourInTimezone(instant, 'Asia/Shanghai')).toBe(0);
    expect(localYearMonthInTimezone(instant, 'Asia/Shanghai')).toEqual({
      year: 2025,
      month: 4,
      ymd: '2025-04-01',
    });

    expect(todayYmd(instant, 'America/New_York')).toBe('2025-03-31');
    expect(localHourInTimezone(instant, 'America/New_York')).toBe(12);

    expect(isValidTimezone('Asia/Shanghai')).toBe(true);
    expect(isValidTimezone('Invalid/Zone')).toBe(false);
  });
});

describe('lunar calendar conversion (1900-2100)', () => {
  it('converts known solar dates including leap months accurately', () => {
    // 2025 Chinese New Year: 2025-01-29 -> 正月初一
    const cny2025 = solarToLunar('2025-01-29');
    expect(cny2025).not.toBeNull();
    expect(cny2025).toMatchObject({ year: 2025, month: 1, day: 1, isLeap: false });
    expect(formatLunarDate(cny2025!)).toBe('乙巳年正月初一');

    // 2025 Leap Month 6 starts on 2025-07-25
    expect(leapMonth(2025)).toBe(6);
    expect(leapDays(2025)).toBe(29);
    const leap6 = solarToLunar('2025-07-25');
    expect(leap6).toMatchObject({ year: 2025, month: 6, day: 1, isLeap: true });
    expect(formatLunarDate(leap6!)).toBe('乙巳年闰六月初一');
    expect(lunarToSolar({ year: 2025, month: 6, day: 1, isLeap: true })).toBe('2025-07-25');

    // Verify 2053-06-15 (which had a known bug in legacy SubsTracker table)
    const d2053 = solarToLunar('2053-06-15');
    expect(d2053).toMatchObject({ year: 2053, month: 4, day: 29, isLeap: false });
    expect(lunarToSolar({ year: 2053, month: 4, day: 29, isLeap: false })).toBe('2053-06-15');
  });

  it('matches ICU Chinese calendar across sampled dates 1950-2099', () => {
    const fmt = new Intl.DateTimeFormat('en-u-ca-chinese', {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      timeZone: 'Asia/Shanghai',
    });

    for (let year = 1950; year <= 2099; year += 7) {
      for (const [month, day] of [
        [2, 10],
        [7, 25],
        [11, 18],
      ] as const) {
        const ymd = formatYmd(year, month, day);
        const lunar = solarToLunar(ymd);
        expect(lunar).not.toBeNull();

        const dt = new Date(Date.UTC(year, month - 1, day, 4, 0, 0));
        const parts = Object.fromEntries(fmt.formatToParts(dt).map((p) => [p.type, p.value]));
        const icuLeap = parts.month.endsWith('bis');
        const icuMonth = Number.parseInt(parts.month, 10);
        const icuDay = Number.parseInt(parts.day, 10);
        const icuYear = Number.parseInt(parts.relatedYear ?? parts.year, 10);

        expect(lunar!.year).toBe(icuYear);
        expect(lunar!.month).toBe(icuMonth);
        expect(lunar!.day).toBe(icuDay);
        expect(lunar!.isLeap).toBe(icuLeap);
        expect(lunarToSolar(lunar!)).toBe(ymd);
      }
    }
  });

  it('advances lunar periods across leap months and clamps day 30 to 29', () => {
    // 2025 闰六月初一 + 1 month -> 2025 七月初一
    const fromLeap = addLunarPeriod({ year: 2025, month: 6, day: 1, isLeap: true }, 1, 'month');
    expect(fromLeap).toMatchObject({ year: 2025, month: 7, day: 1, isLeap: false });

    // 2025 闰六月十五 + 1 year -> 2026 六月十五 (2026 has no leap month)
    const yearFromLeap = addLunarPeriod({ year: 2025, month: 6, day: 15, isLeap: true }, 1, 'year');
    expect(yearFromLeap).toMatchObject({ year: 2026, month: 6, day: 15, isLeap: false });

    // Find a month with 30 days followed by a 29-day month: 2025 正月 (30 days) -> 2025 二月 (29 days)
    const clamped = addLunarPeriod({ year: 2025, month: 1, day: 30, isLeap: false }, 1, 'month');
    expect(clamped).toMatchObject({ year: 2025, month: 2, day: 29, isLeap: false });

    // Lunar day addition round-trips via solar calendar
    const plus10Days = addLunarPeriod({ year: 2025, month: 6, day: 25, isLeap: false }, 10, 'day');
    expect(plus10Days).not.toBeNull();
    expect(diffCalendarDays(lunarToSolar({ year: 2025, month: 6, day: 25, isLeap: false })!, lunarToSolar(plus10Days!)!)).toBe(10);
  });
});
