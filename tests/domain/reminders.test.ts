import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REMINDER_OFFSETS,
  deriveNextReminderDate,
  evaluateSubscriptionReminders,
  normalizeReminderOffsets,
  validateOverdueRepeatHours,
} from '@/domain';

describe('reminder rules validation and dual-track evaluation', () => {
  it('validates, deduplicates, and sorts reminderOffsetsDays descending', () => {
    expect(DEFAULT_REMINDER_OFFSETS).toEqual([7, 3, 1, 0]);
    expect(normalizeReminderOffsets([0, 7, 3, 7, 1])).toEqual([7, 3, 1, 0]);
    expect(normalizeReminderOffsets([])).toEqual([]);
    expect(() => normalizeReminderOffsets([-1])).toThrow(RangeError);
    expect(() => normalizeReminderOffsets([366])).toThrow(RangeError);
    expect(() => normalizeReminderOffsets([1.5])).toThrow(RangeError);
    expect(() => normalizeReminderOffsets([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])).toThrow(RangeError);
  });

  it('validates overdueRepeatHours bounds', () => {
    expect(validateOverdueRepeatHours(null)).toBeNull();
    expect(validateOverdueRepeatHours(undefined)).toBeNull();
    expect(validateOverdueRepeatHours(1)).toBe(1);
    expect(validateOverdueRepeatHours(24)).toBe(24);
    expect(validateOverdueRepeatHours(168)).toBe(168);
    expect(() => validateOverdueRepeatHours(0)).toThrow(RangeError);
    expect(() => validateOverdueRepeatHours(169)).toThrow(RangeError);
    expect(() => validateOverdueRepeatHours(2.5)).toThrow(RangeError);
  });

  it('gates offset reminders by digestHour while running overdue reminders every hour', () => {
    const sub = {
      id: 'sub_1',
      status: 'active' as const,
      nextBillingDate: '2025-05-10',
      reminderOffsetsDays: [7, 3, 1, 0],
      overdueRepeatHours: 6,
      overdueAcknowledgedAt: null,
    };

    // 3 days before, at digestHour = 9 -> matches offset_3
    const atDigest = evaluateSubscriptionReminders({
      subscription: sub,
      today: '2025-05-07',
      localHour: 9,
      digestHour: 9,
      now: new Date('2025-05-07T01:00:00.000Z'),
    });
    expect(atDigest.daysRemaining).toBe(3);
    expect(atDigest.candidates).toEqual([
      {
        kind: 'offset',
        offsetDays: 3,
        ruleKey: 'offset_3',
        dedupeKey: 'sub_1:offset_3:2025-05-10',
        daysRemaining: 3,
      },
    ]);

    // 3 days before, before digestHour (08:00 local) -> suppressed
    const beforeDigest = evaluateSubscriptionReminders({
      subscription: sub,
      today: '2025-05-07',
      localHour: 8,
      digestHour: 9,
      now: new Date('2025-05-07T00:00:00.000Z'),
    });
    expect(beforeDigest.candidates).toEqual([]);

    // 3 days before, AFTER digestHour (14:00 local, e.g. retry after a failed 09:00 run or DST
    // skip) -> still fires; dedupeKey prevents duplicate delivery.
    const afterDigest = evaluateSubscriptionReminders({
      subscription: sub,
      today: '2025-05-07',
      localHour: 14,
      digestHour: 9,
      now: new Date('2025-05-07T06:00:00.000Z'),
    });
    expect(afterDigest.candidates).toEqual(atDigest.candidates);

    // digestHour = null allows offset reminder at any hour (dedupeKey prevents duplicate firing)
    const anyHour = evaluateSubscriptionReminders({
      subscription: sub,
      today: '2025-05-10',
      localHour: 22,
      digestHour: null,
      now: new Date('2025-05-10T14:00:00.000Z'),
    });
    expect(anyHour.candidates[0]).toMatchObject({
      kind: 'offset',
      offsetDays: 0,
      dedupeKey: 'sub_1:offset_0:2025-05-10',
    });

    // Overdue (daysRemaining = -1) fires even when localHour !== digestHour
    const nowOverdue = new Date('2025-05-11T06:00:00.000Z');
    const expectedBucket = Math.floor(Math.floor(nowOverdue.getTime() / 3_600_000) / 6);
    const overdue = evaluateSubscriptionReminders({
      subscription: sub,
      today: '2025-05-11',
      localHour: 14,
      digestHour: 9,
      now: nowOverdue,
    });
    expect(overdue.daysRemaining).toBe(-1);
    expect(overdue.candidates).toEqual([
      {
        kind: 'overdue',
        bucket: expectedBucket,
        ruleKey: 'overdue',
        dedupeKey: `sub_1:overdue:${expectedBucket}`,
        daysRemaining: -1,
      },
    ]);

    // Acknowledged overdue stops overdue repeats
    const acked = evaluateSubscriptionReminders({
      subscription: { ...sub, overdueAcknowledgedAt: '2025-05-11T05:00:00.000Z' },
      today: '2025-05-11',
      localHour: 14,
      digestHour: 9,
      now: nowOverdue,
    });
    expect(acked.candidates).toEqual([]);

    // Paused or canceled never triggers reminders
    expect(
      evaluateSubscriptionReminders({
        subscription: { ...sub, status: 'paused' },
        today: '2025-05-10',
        localHour: 9,
        digestHour: 9,
        now: new Date('2025-05-10T01:00:00.000Z'),
      }).candidates,
    ).toEqual([]);
  });

  it('derives nextReminderDate accurately', () => {
    const sub = {
      status: 'active' as const,
      nextBillingDate: '2025-05-10',
      reminderOffsetsDays: [7, 3, 1, 0],
    };
    expect(deriveNextReminderDate(sub, '2025-05-01')).toBe('2025-05-03');
    expect(deriveNextReminderDate(sub, '2025-05-03')).toBe('2025-05-03');
    expect(deriveNextReminderDate(sub, '2025-05-08')).toBe('2025-05-09');
    expect(deriveNextReminderDate(sub, '2025-05-10')).toBe('2025-05-10');
    expect(deriveNextReminderDate(sub, '2025-05-11')).toBeNull();
    expect(deriveNextReminderDate({ ...sub, reminderOffsetsDays: [] }, '2025-05-01')).toBeNull();
    expect(deriveNextReminderDate({ ...sub, status: 'canceled' }, '2025-05-01')).toBeNull();
  });
});
