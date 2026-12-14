import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubscription, upsertChannel, upsertSettings } from '../../src/worker/db/repositories';
import type { Bindings } from '../../src/worker/env';
import { runScheduler } from '../../src/worker/scheduler';
import { resetTestDnsResolver, usePublicTestDnsResolver } from './dns-fixture';
import { MockD1Database } from './mock-d1';

async function seed(
  db: MockD1Database,
  timezone: string,
  digestHour: string,
  nextBillingDate: string,
): Promise<Bindings> {
  const env: Bindings = { DB: db };
  await upsertSettings(
    db,
    [
      ['timezone', timezone],
      ['digest_hour', digestHour],
      ['default_currency', 'CNY'],
      ['setup_completed', 'true'],
    ],
    '2026-01-01T00:00:00.000Z',
  );
  await upsertChannel(db, 'notifyx', true, { apiKey: 'notifyx-retry-key-12345' }, '2026-01-01T00:00:00.000Z');
  await createSubscription(db, {
    id: 'sub-offset',
    name: 'Offset Sub',
    category: '',
    status: 'active',
    renewalPolicy: 'manual_renew',
    calendarType: 'solar',
    intervalValue: 1,
    intervalUnit: 'month',
    endOfMonth: false,
    startDate: null,
    nextBillingDate,
    amount: 10,
    currency: 'CNY',
    reminderOffsetsDays: [0],
    overdueRepeatHours: null,
    overdueAcknowledgedAt: null,
    notes: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });
  return env;
}

describe('Scheduler reminder retry & DST behavior (F-07/F-08)', () => {
  beforeEach(() => {
    usePublicTestDnsResolver();
  });

  afterEach(() => {
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  it('retries a failed offset reminder later the same day after digestHour (window stays open)', async () => {
    const db = new MockD1Database();
    const env = await seed(db, 'Asia/Shanghai', '9', '2026-05-10');

    // 08:00 local (before digestHour): not eligible.
    const beforeWindow = await runScheduler(env, new Date('2026-05-10T00:00:00.000Z'));
    expect(beforeWindow.inWindow).toBe(false);
    expect(beforeWindow.matchedCount).toBe(0);
    expect(beforeWindow.sentCount).toBe(0);

    // 09:00 local: eligible, but every channel fails -> no dedupe key written.
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('upstream 502 error', { status: 502 }));
    const failedRun = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(failedRun.inWindow).toBe(true);
    expect(failedRun.matchedCount).toBe(1);
    expect(failedRun.sentCount).toBe(0);

    // 10:00 local: still inside the same local day's digest window -> retry succeeds.
    fetchMock.mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const retryRun = await runScheduler(env, new Date('2026-05-10T02:00:00.000Z'));
    expect(retryRun.inWindow).toBe(true);
    expect(retryRun.matchedCount).toBe(1);
    expect(retryRun.dedupedCount).toBe(0);
    expect(retryRun.sentCount).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 14:00 local: same candidate now deduped (only one successful notification per day).
    const laterRun = await runScheduler(env, new Date('2026-05-10T06:00:00.000Z'));
    expect(laterRun.inWindow).toBe(true);
    expect(laterRun.matchedCount).toBe(1);
    expect(laterRun.dedupedCount).toBe(1);
    expect(laterRun.sentCount).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fires on the first run after a DST spring-forward skipped digestHour (America/New_York 02:00)', async () => {
    // 2026-03-08: clocks jump 01:59 EST -> 03:00 EDT, so local hour 02 never occurs.
    const db = new MockD1Database();
    const env = await seed(db, 'America/New_York', '2', '2026-03-08');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));

    // 06:30Z = 01:30 EST (local hour 1 < 2) -> no reminder yet.
    const before = await runScheduler(env, new Date('2026-03-08T06:30:00.000Z'));
    expect(before.inWindow).toBe(false);
    expect(before.localHour).toBe(1);
    expect(before.matchedCount).toBe(0);
    expect(before.sentCount).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();

    // 07:30Z = 03:30 EDT (local hour 3 >= 2) -> the skipped digest hour fires now.
    const afterSkip = await runScheduler(env, new Date('2026-03-08T07:30:00.000Z'));
    expect(afterSkip.inWindow).toBe(true);
    expect(afterSkip.localHour).toBe(3);
    expect(afterSkip.matchedCount).toBe(1);
    expect(afterSkip.sentCount).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Re-run later that day is deduped.
    const duplicate = await runScheduler(env, new Date('2026-03-08T08:30:00.000Z'));
    expect(duplicate.dedupedCount).toBe(1);
    expect(duplicate.sentCount).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
