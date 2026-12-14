import { describe, expect, it } from 'vitest';
import {
  addDaysYmd,
  addLunarPeriod,
  advanceBillingDate,
  catchUpAutoAdvance,
  diffCalendarDays,
  epochDaysToYmd,
  evaluateSubscriptionReminders,
  isSupportedLunarYmd,
  isSupportedSolarYmd,
  isValidIsoTimestamp,
  localHourInTimezone,
  localNoonIsoForYmd,
  localYearMonthInTimezone,
  lunarToSolar,
  reanchorNextBillingDate,
  solarToLunar,
  ymdToEpochDays,
} from '@/domain';

const lunarMonthly = {
  calendarType: 'lunar' as const,
  intervalValue: 1,
  intervalUnit: 'month' as const,
  endOfMonth: false,
};

describe('lunar month arithmetic walks the real month sequence (leap months included)', () => {
  it('enters and leaves the 2025 leap 6th month instead of skipping it', () => {
    expect(solarToLunar('2025-06-25')).toMatchObject({ year: 2025, month: 6, day: 1, isLeap: false });
    expect(solarToLunar('2025-07-25')).toMatchObject({ year: 2025, month: 6, day: 1, isLeap: true });
    expect(solarToLunar('2025-08-23')).toMatchObject({ year: 2025, month: 7, day: 1, isLeap: false });

    expect(advanceBillingDate('2025-06-25', lunarMonthly)).toBe('2025-07-25');
    expect(advanceBillingDate('2025-07-25', lunarMonthly)).toBe('2025-08-23');

    // 13 lunar months from regular 六月初一 lands on 2026 六月初一 (2026-07-14), not 5th month.
    const start = solarToLunar('2025-06-25')!;
    const plus13 = addLunarPeriod(start, 13, 'month');
    expect(plus13).toMatchObject({ year: 2026, month: 6, day: 1, isLeap: false });
    expect(lunarToSolar(plus13!)).toBe('2026-07-14');
  });

  it('enters and leaves the 2023 leap 2nd month', () => {
    expect(solarToLunar('2023-02-20')).toMatchObject({ year: 2023, month: 2, day: 1, isLeap: false });
    expect(advanceBillingDate('2023-02-20', lunarMonthly)).toBe('2023-03-22');
    expect(advanceBillingDate('2023-03-22', lunarMonthly)).toBe('2023-04-20');
    expect(advanceBillingDate('2023-04-20', lunarMonthly)).toBe('2023-05-19');
  });

  it('clamps day 30 when stepping into the shorter 2025 leap 6th month', () => {
    // 2025-07-24 is 六月三十 (regular 6th month has 30 days); leap 6th month has 29 days.
    expect(solarToLunar('2025-07-24')).toMatchObject({ year: 2025, month: 6, day: 30, isLeap: false });
    expect(advanceBillingDate('2025-07-24', lunarMonthly)).toBe('2025-08-22');
    expect(solarToLunar('2025-08-22')).toMatchObject({ year: 2025, month: 6, day: 29, isLeap: true });
  });

  it('handles multi-month and yearly spans across leap months', () => {
    // 2023 has a leap 2nd month, so 12 lunar months from 2023 二月初一 lands on 2024 正月初一
    // (2024-02-10); 13 lunar months lands on 2024 二月初一 (2024-03-10).
    const lunar2023 = solarToLunar('2023-02-20')!;
    const after12 = addLunarPeriod(lunar2023, 12, 'month');
    expect(after12).toMatchObject({ year: 2024, month: 1, day: 1, isLeap: false });
    expect(lunarToSolar(after12!)).toBe('2024-02-10');
    const after13 = addLunarPeriod(lunar2023, 13, 'month');
    expect(after13).toMatchObject({ year: 2024, month: 2, day: 1, isLeap: false });
    expect(lunarToSolar(after13!)).toBe('2024-03-10');

    // Multi-month walk: 2025-06-25 + 2 months = 七月初一
    expect(advanceBillingDate('2025-06-25', { ...lunarMonthly, intervalValue: 2 })).toBe('2025-08-23');

    // Walking off the end of the 1900-2100 table returns null instead of an invalid date.
    expect(addLunarPeriod({ year: 2100, month: 12, day: 1, isLeap: false }, 1, 'month')).toBeNull();
    expect(() => addLunarPeriod({ year: 2025, month: 1, day: 1, isLeap: false }, -1, 'month')).toThrow(
      RangeError,
    );
  });
});

describe('supported date ranges and year-0..99 epoch handling', () => {
  it('validates lunar and solar supported ranges', () => {
    expect(isSupportedLunarYmd('1900-01-31')).toBe(true);
    expect(isSupportedLunarYmd('2100-12-31')).toBe(true);
    expect(isSupportedLunarYmd('1900-01-30')).toBe(false);
    expect(isSupportedLunarYmd('1899-12-31')).toBe(false);
    expect(isSupportedLunarYmd('2101-01-01')).toBe(false);

    expect(isSupportedSolarYmd('1900-01-01')).toBe(true);
    expect(isSupportedSolarYmd('2100-12-31')).toBe(true);
    expect(isSupportedSolarYmd('1899-12-31')).toBe(false);
    expect(isSupportedSolarYmd('2101-01-01')).toBe(false);
    expect(isSupportedSolarYmd('2025-02-29')).toBe(false);
  });

  it('handles years 0000-0099 without Date.UTC mapping them to the 1900s', () => {
    expect(addDaysYmd('0050-01-01', 1)).toBe('0050-01-02');
    expect(addDaysYmd('0099-12-31', 1)).toBe('0100-01-01');
    expect(addDaysYmd('0004-02-28', 1)).toBe('0004-02-29');
    expect(addDaysYmd('0050-01-01', -1)).toBe('0049-12-31');
    expect(diffCalendarDays('0050-01-01', '0050-01-02')).toBe(1);
    expect(epochDaysToYmd(ymdToEpochDays('0050-01-01'))).toBe('0050-01-01');
  });

  it('validates strict ISO timestamps', () => {
    expect(isValidIsoTimestamp('2026-05-10T01:00:00.000Z')).toBe(true);
    expect(isValidIsoTimestamp('2026-05-10T01:00:00Z')).toBe(true);
    expect(isValidIsoTimestamp('2026-05-10T09:00:00+08:00')).toBe(true);
    expect(isValidIsoTimestamp('2026-02-30T00:00:00Z')).toBe(false);
    expect(isValidIsoTimestamp('2026-05-10T25:00:00Z')).toBe(false);
    expect(isValidIsoTimestamp('2026-05-10')).toBe(false);
    expect(isValidIsoTimestamp('not-a-timestamp')).toBe(false);
    expect(isValidIsoTimestamp(null)).toBe(false);
    expect(isValidIsoTimestamp(1778374800000)).toBe(false);
  });
});

describe('local-noon paidAt helper', () => {
  it('maps a civil date to local noon across timezones and DST', () => {
    expect(localNoonIsoForYmd('2026-05-11', 'Asia/Shanghai')).toBe('2026-05-11T04:00:00.000Z');
    expect(localNoonIsoForYmd('2026-05-11', 'UTC')).toBe('2026-05-11T12:00:00.000Z');
    expect(localNoonIsoForYmd('2026-05-11', 'America/New_York')).toBe('2026-05-11T16:00:00.000Z');
    expect(localNoonIsoForYmd('2026-01-15', 'America/New_York')).toBe('2026-01-15T17:00:00.000Z');
    // DST boundary days: 2026-03-08 springs forward (EDT by noon), 2026-11-01 falls back (EST by noon)
    expect(localNoonIsoForYmd('2026-03-08', 'America/New_York')).toBe('2026-03-08T16:00:00.000Z');
    expect(localNoonIsoForYmd('2026-11-01', 'America/New_York')).toBe('2026-11-01T17:00:00.000Z');
    expect(localNoonIsoForYmd('2026-05-11', 'Asia/Kolkata')).toBe('2026-05-11T06:30:00.000Z');

    // Round-trips back to the same local calendar date / month attribution
    for (const [ymd, tz] of [
      ['2026-05-11', 'Asia/Shanghai'],
      ['2026-05-11', 'America/New_York'],
      ['2026-03-08', 'America/New_York'],
      ['2026-11-01', 'America/New_York'],
    ] as const) {
      expect(localYearMonthInTimezone(localNoonIsoForYmd(ymd, tz), tz)).toEqual({
        year: 2026,
        month: Number(ymd.slice(5, 7)),
        ymd,
      });
    }
    expect(() => localNoonIsoForYmd('2026-05-11', 'Invalid/Zone')).toThrow(RangeError);
    expect(() => localNoonIsoForYmd('2026-02-30', 'UTC')).toThrow(RangeError);
  });
});

describe('reanchorNextBillingDate (no-payment forward re-anchoring)', () => {
  it('moves overdue monthly dates to the first cycle on/after today and leaves others untouched', () => {
    const monthly = {
      calendarType: 'solar' as const,
      intervalValue: 1,
      intervalUnit: 'month' as const,
      endOfMonth: false,
    };
    expect(reanchorNextBillingDate('2026-03-10', monthly, '2026-05-10')).toBe('2026-05-10');
    expect(reanchorNextBillingDate('2026-03-10', monthly, '2026-05-11')).toBe('2026-06-10');
    // already today or in the future -> unchanged
    expect(reanchorNextBillingDate('2026-05-10', monthly, '2026-05-10')).toBe('2026-05-10');
    expect(reanchorNextBillingDate('2026-06-10', monthly, '2026-05-10')).toBe('2026-06-10');
  });

  it('uses exact cycle arithmetic for daily intervals', () => {
    const weekly = {
      calendarType: 'solar' as const,
      intervalValue: 7,
      intervalUnit: 'day' as const,
      endOfMonth: false,
    };
    expect(reanchorNextBillingDate('2026-05-01', weekly, '2026-05-10')).toBe('2026-05-15');
    expect(reanchorNextBillingDate('2026-05-01', weekly, '2026-05-08')).toBe('2026-05-08');

    const every3Days = { ...weekly, intervalValue: 3 };
    expect(reanchorNextBillingDate('2026-05-01', every3Days, '2026-05-06')).toBe('2026-05-07');
  });

  it('walks lunar months correctly across leap months and rejects out-of-range lunar dates', () => {
    // 2025-06-25 is 六月初一; next cycle 2025-07-25 (闰六月初一) is still before 2025-08-01,
    // so the first cycle on/after 2025-08-01 is 七月初一 = 2025-08-23.
    expect(reanchorNextBillingDate('2025-06-25', lunarMonthly, '2025-08-01')).toBe('2025-08-23');
    expect(reanchorNextBillingDate('2025-06-25', lunarMonthly, '2025-07-25')).toBe('2025-07-25');
    expect(() => reanchorNextBillingDate('1899-12-31', lunarMonthly, '2026-05-10')).toThrow(RangeError);
  });
});

describe('digestHour window semantics: first run at/after digestHour, dedupe prevents repeats', () => {
  const baseSub = {
    id: 'sub_digest',
    status: 'active' as const,
    nextBillingDate: '2026-05-10',
    reminderOffsetsDays: [7, 3, 1, 0],
    overdueRepeatHours: null,
    overdueAcknowledgedAt: null,
  };

  it('suppresses before digestHour and fires at or after it for digestHour 0, 9, 23', () => {
    // digestHour = 9
    const early = evaluateSubscriptionReminders({
      subscription: baseSub,
      today: '2026-05-07',
      localHour: 8,
      digestHour: 9,
      now: new Date('2026-05-07T00:00:00.000Z'),
    });
    expect(early.candidates).toEqual([]);
    for (const hour of [9, 10, 14, 23]) {
      const late = evaluateSubscriptionReminders({
        subscription: baseSub,
        today: '2026-05-07',
        localHour: hour,
        digestHour: 9,
        now: new Date('2026-05-07T00:00:00.000Z'),
      });
      expect(late.candidates, `hour=${hour}`).toHaveLength(1);
      expect(late.candidates[0]).toMatchObject({ ruleKey: 'offset_3' });
    }

    // digestHour = 0 opens at midnight and stays open all day
    for (const hour of [0, 1, 23]) {
      const res = evaluateSubscriptionReminders({
        subscription: baseSub,
        today: '2026-05-07',
        localHour: hour,
        digestHour: 0,
        now: new Date('2026-05-07T00:00:00.000Z'),
      });
      expect(res.candidates, `digestHour=0 hour=${hour}`).toHaveLength(1);
    }

    // digestHour = 23 only opens at 23:xx
    for (const hour of [0, 22]) {
      const res = evaluateSubscriptionReminders({
        subscription: baseSub,
        today: '2026-05-07',
        localHour: hour,
        digestHour: 23,
        now: new Date('2026-05-07T00:00:00.000Z'),
      });
      expect(res.candidates, `digestHour=23 hour=${hour}`).toEqual([]);
    }
    const at23 = evaluateSubscriptionReminders({
      subscription: baseSub,
      today: '2026-05-07',
      localHour: 23,
      digestHour: 23,
      now: new Date('2026-05-07T15:00:00.000Z'),
    });
    expect(at23.candidates).toHaveLength(1);
  });

  it('fires on the first run after a DST spring-forward skipped the configured hour', () => {
    // America/New_York 2026-03-08: 01:59 EST -> 03:00 EDT (02:xx does not exist locally).
    expect(localHourInTimezone(new Date('2026-03-08T06:30:00.000Z'), 'America/New_York')).toBe(1);
    expect(localHourInTimezone(new Date('2026-03-08T07:30:00.000Z'), 'America/New_York')).toBe(3);

    const dueSub = {
      ...baseSub,
      nextBillingDate: '2026-03-08',
      reminderOffsetsDays: [0],
    };
    const before = evaluateSubscriptionReminders({
      subscription: dueSub,
      today: '2026-03-08',
      localHour: 1,
      digestHour: 2,
      now: new Date('2026-03-08T06:30:00.000Z'),
    });
    expect(before.candidates).toEqual([]);

    const afterSkip = evaluateSubscriptionReminders({
      subscription: dueSub,
      today: '2026-03-08',
      localHour: 3,
      digestHour: 2,
      now: new Date('2026-03-08T07:30:00.000Z'),
    });
    expect(afterSkip.candidates).toHaveLength(1);
    expect(afterSkip.candidates[0]).toMatchObject({
      kind: 'offset',
      ruleKey: 'offset_0',
      dedupeKey: 'sub_digest:offset_0:2026-03-08',
    });
  });
});

describe('catchUpAutoAdvance remaining invariants', () => {
  it('does not advance due-day/overdue-manual subscriptions and keeps cap behavior', () => {
    const base = {
      status: 'active' as const,
      renewalPolicy: 'auto_advance' as const,
      calendarType: 'solar' as const,
      intervalValue: 1,
      intervalUnit: 'month' as const,
      endOfMonth: false,
      nextBillingDate: '2026-05-10',
      amount: 10,
      currency: 'CNY',
      overdueAcknowledgedAt: null,
    };
    expect(catchUpAutoAdvance(base, '2026-05-10').advancedCycles).toBe(0);
    expect(catchUpAutoAdvance({ ...base, renewalPolicy: 'manual_renew' }, '2026-06-10').advancedCycles).toBe(0);
    expect(catchUpAutoAdvance({ ...base, status: 'paused' }, '2026-06-10').advancedCycles).toBe(0);
  });
});
