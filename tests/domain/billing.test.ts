import { describe, expect, it } from 'vitest';
import {
  MAX_CATCHUP_CYCLES_LUNAR,
  MAX_CATCHUP_CYCLES_SOLAR,
  advanceBillingDate,
  catchUpAutoAdvance,
  computeDaysRemaining,
  normalizeBillingSchedule,
  presetToSchedule,
  renewSubscription,
  scheduleToPreset,
} from '@/domain';

describe('billing schedule and cycle calculation', () => {
  it('maps presets and normalizes endOfMonth exclusively for solar monthly', () => {
    expect(presetToSchedule('weekly')).toEqual({ intervalValue: 7, intervalUnit: 'day' });
    expect(presetToSchedule('quarterly')).toEqual({ intervalValue: 3, intervalUnit: 'month' });
    expect(scheduleToPreset(1, 'month')).toBe('monthly');
    expect(scheduleToPreset(1, 'year')).toBe('yearly');
    expect(scheduleToPreset(14, 'day')).toBe('custom');

    expect(
      normalizeBillingSchedule({
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        endOfMonth: true,
      }).endOfMonth,
    ).toBe(true);

    expect(
      normalizeBillingSchedule({
        calendarType: 'lunar',
        intervalValue: 1,
        intervalUnit: 'month',
        endOfMonth: true,
      }).endOfMonth,
    ).toBe(false);

    expect(
      normalizeBillingSchedule({
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'year',
        endOfMonth: true,
      }).endOfMonth,
    ).toBe(false);
  });

  it('clamps solar end-of-month and leap-day dates cleanly', () => {
    const monthlyNoEom = {
      calendarType: 'solar' as const,
      intervalValue: 1,
      intervalUnit: 'month' as const,
      endOfMonth: false,
    };
    expect(advanceBillingDate('2025-01-31', monthlyNoEom)).toBe('2025-02-28');
    expect(advanceBillingDate('2024-01-31', monthlyNoEom)).toBe('2024-02-29');
    expect(advanceBillingDate('2025-02-28', monthlyNoEom)).toBe('2025-03-28');

    const monthlyWithEom = { ...monthlyNoEom, endOfMonth: true };
    expect(advanceBillingDate('2025-01-31', monthlyWithEom)).toBe('2025-02-28');
    expect(advanceBillingDate('2025-02-28', monthlyWithEom)).toBe('2025-03-31');
    expect(advanceBillingDate('2025-03-31', monthlyWithEom)).toBe('2025-04-30');

    const yearly = {
      calendarType: 'solar' as const,
      intervalValue: 1,
      intervalUnit: 'year' as const,
      endOfMonth: false,
    };
    expect(advanceBillingDate('2024-02-29', yearly)).toBe('2025-02-28');
  });

  it('advances lunar billing dates across leap months', () => {
    // 2025-07-25 is 乙巳年闰六月初一 -> +1 lunar month -> 七月初一 (2025-08-23)
    const next = advanceBillingDate('2025-07-25', {
      calendarType: 'lunar',
      intervalValue: 1,
      intervalUnit: 'month',
      endOfMonth: false,
    });
    expect(next).toBe('2025-08-23');
  });
});

describe('auto_advance catch-up and manual/reset renew', () => {
  const baseSub = {
    status: 'active' as const,
    renewalPolicy: 'auto_advance' as const,
    calendarType: 'solar' as const,
    intervalValue: 1,
    intervalUnit: 'month' as const,
    endOfMonth: false,
    nextBillingDate: '2025-03-15',
    amount: 30,
    currency: 'CNY',
    overdueAcknowledgedAt: '2025-03-16T00:00:00.000Z',
  };

  it('does NOT advance on due day (daysRemaining === 0) so due-day reminders fire', () => {
    expect(computeDaysRemaining('2025-03-15', baseSub.nextBillingDate)).toBe(0);
    const res = catchUpAutoAdvance(baseSub, '2025-03-15');
    expect(res.advancedCycles).toBe(0);
    expect(res.nextBillingDate).toBe('2025-03-15');
    expect(res.autoPayments).toEqual([]);
  });

  it('catches up overdue auto_advance cycles and emits contiguous auto payment records', () => {
    const res = catchUpAutoAdvance(baseSub, '2025-05-20');
    expect(res.advancedCycles).toBe(3);
    expect(res.nextBillingDate).toBe('2025-06-15');
    expect(res.overdueAcknowledgedAt).toBeNull();
    expect(res.hitCatchupCap).toBe(false);
    expect(res.autoPayments).toEqual([
      { kind: 'auto', amount: 30, currency: 'CNY', periodStart: '2025-03-15', periodEnd: '2025-04-15' },
      { kind: 'auto', amount: 30, currency: 'CNY', periodStart: '2025-04-15', periodEnd: '2025-05-15' },
      { kind: 'auto', amount: 30, currency: 'CNY', periodStart: '2025-05-15', periodEnd: '2025-06-15' },
    ]);
  });

  it('enforces bounded catch-up limits for solar (120) and lunar (60)', () => {
    const ancientSolar = { ...baseSub, intervalUnit: 'day' as const, intervalValue: 1, nextBillingDate: '2024-01-01' };
    const solarRes = catchUpAutoAdvance(ancientSolar, '2025-12-31');
    expect(solarRes.advancedCycles).toBe(MAX_CATCHUP_CYCLES_SOLAR);
    expect(solarRes.hitCatchupCap).toBe(true);

    const ancientLunar = { ...baseSub, calendarType: 'lunar' as const, nextBillingDate: '2015-01-01' };
    const lunarRes = catchUpAutoAdvance(ancientLunar, '2026-01-01');
    expect(lunarRes.advancedCycles).toBe(MAX_CATCHUP_CYCLES_LUNAR);
    expect(lunarRes.hitCatchupCap).toBe(true);
  });

  it('does not auto-advance paused, canceled, or manual/reset subscriptions', () => {
    expect(catchUpAutoAdvance({ ...baseSub, status: 'paused' }, '2025-06-01').advancedCycles).toBe(0);
    expect(catchUpAutoAdvance({ ...baseSub, status: 'canceled' }, '2025-06-01').advancedCycles).toBe(0);
    expect(catchUpAutoAdvance({ ...baseSub, renewalPolicy: 'manual_renew' }, '2025-06-01').advancedCycles).toBe(0);
    expect(catchUpAutoAdvance({ ...baseSub, renewalPolicy: 'reset_on_pay' }, '2025-06-01').advancedCycles).toBe(0);
  });

  it('handles manual_renew and reset_on_pay renewal policies accurately', () => {
    // manual_renew paid early: anchors at current nextBillingDate
    const manualEarly = renewSubscription(
      { ...baseSub, renewalPolicy: 'manual_renew', nextBillingDate: '2025-05-20' },
      { paidAtYmd: '2025-05-10' },
    );
    expect(manualEarly.nextBillingDate).toBe('2025-06-20');
    expect(manualEarly.payment.periodStart).toBe('2025-05-20');
    expect(manualEarly.overdueAcknowledgedAt).toBeNull();

    // manual_renew paid late: anchors at paidAtYmd
    const manualLate = renewSubscription(
      { ...baseSub, renewalPolicy: 'manual_renew', nextBillingDate: '2025-05-01' },
      { paidAtYmd: '2025-05-10', cycles: 2, amount: null, note: '2 months' },
    );
    expect(manualLate.nextBillingDate).toBe('2025-07-10');
    expect(manualLate.payment).toEqual({
      kind: 'manual',
      amount: null,
      currency: 'CNY',
      periodStart: '2025-05-10',
      periodEnd: '2025-07-10',
      note: '2 months',
    });

    // reset_on_pay paid early: resets period from paidAtYmd
    const resetEarly = renewSubscription(
      { ...baseSub, renewalPolicy: 'reset_on_pay', nextBillingDate: '2025-05-20' },
      { paidAtYmd: '2025-05-10' },
    );
    expect(resetEarly.nextBillingDate).toBe('2025-06-10');
    expect(resetEarly.payment.periodStart).toBe('2025-05-10');

    // paused/canceled cannot be renewed
    expect(() =>
      renewSubscription({ ...baseSub, status: 'paused' }, { paidAtYmd: '2025-05-10' }),
    ).toThrow();
  });
});
