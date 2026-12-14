import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSubscription,
  insertDeliveryLog,
  listAllPayments,
  listDeliveryLogs,
  listSchedulerRuns,
  upsertChannel,
  upsertSettings,
} from '../../src/worker/db/repositories';
import type { Bindings } from '../../src/worker/env';
import { runScheduler } from '../../src/worker/scheduler';
import { resetTestDnsResolver, usePublicTestDnsResolver } from './dns-fixture';
import { MockD1Database } from './mock-d1';

describe('Worker Scheduler (Cron)', () => {
  let db: MockD1Database;
  let env: Bindings;

  beforeEach(async () => {
    usePublicTestDnsResolver();
    db = new MockD1Database();
    env = { DB: db };
    await upsertSettings(
      db,
      [
        ['timezone', 'Asia/Shanghai'],
        ['digest_hour', '9'],
        ['default_currency', 'CNY'],
        ['setup_completed', 'true'],
      ],
      '2026-01-01T00:00:00.000Z',
    );
    await upsertChannel(
      db,
      'notifyx',
      true,
      { apiKey: 'secret-notifyx-key-12345' },
      '2026-01-01T00:00:00.000Z',
    );
  });

  afterEach(() => {
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  it('does NOT auto-advance on due day (daysRemaining === 0) so offset_0 fires at digestHour and dedupes', async () => {
    await createSubscription(db, {
      id: 'sub-due-today',
      name: 'Due Today Auto Sub',
      category: 'SaaS',
      status: 'active',
      renewalPolicy: 'auto_advance',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      endOfMonth: false,
      startDate: '2026-04-10',
      nextBillingDate: '2026-05-10',
      amount: 50,
      currency: 'CNY',
      reminderOffsetsDays: [3, 0],
      overdueRepeatHours: null,
      overdueAcknowledgedAt: null,
      notes: '',
      createdAt: '2026-04-10T00:00:00.000Z',
      updatedAt: '2026-04-10T00:00:00.000Z',
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('ok', { status: 200 }));

    // 2026-05-10 08:00 Asia/Shanghai = 2026-05-10T00:00:00.000Z (outside digestHour=9)
    const runOutside = await runScheduler(env, new Date('2026-05-10T00:00:00.000Z'));
    expect(runOutside.inWindow).toBe(false);
    expect(runOutside.sentCount).toBe(0);
    expect(runOutside.autoRenewedCount).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    // 2026-05-10 09:00 Asia/Shanghai = 2026-05-10T01:00:00.000Z (inside digestHour=9)
    const runInside = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(runInside.inWindow).toBe(true);
    expect(runInside.matchedCount).toBe(1);
    expect(runInside.sentCount).toBe(1);
    expect(runInside.autoRenewedCount).toBe(0); // Still 0 on due day!
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Re-running at same hour must dedupe and NOT send again
    const runDuplicate = await runScheduler(env, new Date('2026-05-10T01:30:00.000Z'));
    expect(runDuplicate.matchedCount).toBe(1);
    expect(runDuplicate.dedupedCount).toBe(1);
    expect(runDuplicate.sentCount).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Next day (2026-05-11 09:00 Asia/Shanghai = 2026-05-11T01:00:00.000Z) -> daysRemaining < 0 -> auto_advance runs!
    const runNextDay = await runScheduler(env, new Date('2026-05-11T01:00:00.000Z'));
    expect(runNextDay.autoRenewedCount).toBe(1);
    const payments = await listAllPayments(db);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({
      kind: 'auto',
      periodStart: '2026-05-10',
      periodEnd: '2026-06-10',
    });
  });

  it('runs hourly overdueRepeatHours regardless of digestHour and prevents dedupe if all channels fail', async () => {
    await createSubscription(db, {
      id: 'sub-overdue',
      name: 'Overdue Manual Sub',
      category: '',
      status: 'active',
      renewalPolicy: 'manual_renew',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      endOfMonth: false,
      startDate: null,
      nextBillingDate: '2026-05-08',
      amount: null,
      currency: 'CNY',
      reminderOffsetsDays: [7, 0],
      overdueRepeatHours: 6,
      overdueAcknowledgedAt: null,
      notes: '',
      createdAt: '2026-04-08T00:00:00.000Z',
      updatedAt: '2026-04-08T00:00:00.000Z',
    });

    // Hour 1 (2026-05-10 02:00 Asia/Shanghai -> 2026-05-09T18:00:00Z, NOT digestHour): channel fails first!
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response('Error with key secret-notifyx-key-12345', { status: 502 }),
      );

    const failedRun = await runScheduler(env, new Date('2026-05-09T18:00:00.000Z'));
    expect(failedRun.inWindow).toBe(false);
    expect(failedRun.matchedCount).toBe(1);
    expect(failedRun.sentCount).toBe(0);

    // Check secret redaction in delivery_logs
    const logsAfterFail = await listDeliveryLogs(db);
    expect(logsAfterFail.items[0].status).toBe('failed');
    expect(logsAfterFail.items[0].responseExcerpt).not.toContain('secret-notifyx-key-12345');
    expect(logsAfterFail.items[0].responseExcerpt).toContain('[REDACTED]');

    // Because delivery failed, dedupe was NOT written, so retry in same bucket succeeds!
    fetchSpy.mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const retryRun = await runScheduler(env, new Date('2026-05-09T19:00:00.000Z'));
    expect(retryRun.sentCount).toBe(1);
    expect(retryRun.dedupedCount).toBe(0);

    // Next hour in same 6-hour bucket -> deduped
    const sameBucketRun = await runScheduler(env, new Date('2026-05-09T20:00:00.000Z'));
    expect(sameBucketRun.dedupedCount).toBe(1);
    expect(sameBucketRun.sentCount).toBe(0);

    // 6 hours later (next bucket) -> fires again
    fetchSpy.mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const nextBucketRun = await runScheduler(env, new Date('2026-05-10T00:00:00.000Z'));
    expect(nextBucketRun.sentCount).toBe(1);
  });

  it('idempotently catches up multiple missed auto_advance cycles and prunes >30d logs', async () => {
    await createSubscription(db, {
      id: 'sub-catchup',
      name: 'Catchup Sub',
      category: 'Tools',
      status: 'active',
      renewalPolicy: 'auto_advance',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      endOfMonth: false,
      startDate: null,
      nextBillingDate: '2026-02-15',
      amount: 10,
      currency: 'CNY',
      reminderOffsetsDays: [],
      overdueRepeatHours: null,
      overdueAcknowledgedAt: '2026-02-16T00:00:00.000Z',
      notes: '',
      createdAt: '2026-01-15T00:00:00.000Z',
      updatedAt: '2026-01-15T00:00:00.000Z',
    });

    // Seed an old (>30d) delivery log to verify pruning
    await insertDeliveryLog(db, {
      id: 'old-log-1',
      runId: null,
      subscriptionId: 'sub-catchup',
      ruleKey: 'offset_0',
      channelId: 'notifyx',
      status: 'sent',
      errorMessage: '',
      responseExcerpt: 'ok',
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const run = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(run.autoRenewedCount).toBe(1);

    const payments = await listAllPayments(db);
    // Feb->Mar, Mar->Apr, Apr->May = 3 cycles
    expect(payments).toHaveLength(3);
    expect(payments.every((p) => p.kind === 'auto')).toBe(true);

    // Old delivery log (>30d) should have been pruned
    const logs = await listDeliveryLogs(db);
    expect(logs.items.some((l) => l.id === 'old-log-1')).toBe(false);

    const runs = await listSchedulerRuns(db);
    expect(runs.items).toHaveLength(1);
  });

  it('stops overdue repeat reminders after overdueAcknowledgedAt is set', async () => {
    await createSubscription(db, {
      id: 'sub-ack',
      name: 'Ack Sub',
      category: '',
      status: 'active',
      renewalPolicy: 'manual_renew',
      calendarType: 'solar',
      intervalValue: 1,
      intervalUnit: 'month',
      endOfMonth: false,
      startDate: null,
      nextBillingDate: '2026-05-08',
      amount: 15,
      currency: 'CNY',
      reminderOffsetsDays: [],
      overdueRepeatHours: 4,
      overdueAcknowledgedAt: '2026-05-09T12:00:00.000Z',
      notes: '',
      createdAt: '2026-04-08T00:00:00.000Z',
      updatedAt: '2026-05-09T12:00:00.000Z',
    });

    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const run = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(run.matchedCount).toBe(0);
    expect(run.sentCount).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
