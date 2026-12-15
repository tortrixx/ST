import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeActualSpentInTimezone } from '@/domain';
import {
  applyAutoAdvanceInDb,
  createSubscription,
  getSubscriptionById,
  getExchangeRatesWithCache,
  listAllPayments,
  listPaymentsBySubscription,
  listSchedulerRuns,
  renewSubscriptionInDb,
  upsertChannel,
  upsertSettings,
} from '../../src/worker/db/repositories';
import type { Bindings } from '../../src/worker/env';
import { buildSubscriptionNotificationMessage, runScheduler } from '../../src/worker/scheduler';
import type { Subscription } from '../../src/domain/types';
import { resetTestDnsResolver, usePublicTestDnsResolver } from './dns-fixture';
import { jsonRequest, setupAdmin } from './http-fixture';
import { MockD1Database } from './mock-d1';
import { resetRateLimitsForTests } from '../../src/worker/rate-limit';

function makeSub(overrides: Partial<Subscription> & { id: string }): Subscription {
  return {
    name: 'Test Sub',
    category: 'Tools',
    status: 'active',
    renewalPolicy: 'auto_advance',
    calendarType: 'solar',
    intervalValue: 1,
    intervalUnit: 'month',
    endOfMonth: false,
    startDate: null,
    nextBillingDate: '2026-05-10',
    amount: 10,
    currency: 'CNY',
    reminderOffsetsDays: [],
    overdueRepeatHours: null,
    overdueAcknowledgedAt: null,
    notes: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

async function seedSchedulerEnv(db: MockD1Database, timezone = 'Asia/Shanghai', digestHour = '9'): Promise<Bindings> {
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
  return env;
}

describe('Backend behavior regressions: scheduler isolation, CAS, re-anchor, paidAt, date validation', () => {
  beforeEach(() => {
    usePublicTestDnsResolver();
    resetRateLimitsForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  it('rejects empty or mismatched live rates and preserves a usable stale cache', async () => {
    const db = new MockD1Database();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const now = new Date('2026-05-10T00:00:00Z');
    fetchMock.mockResolvedValueOnce(Response.json({ base: 'CNY', rates: { USD: 0.15, CNY: 9, EUR: -2, pln: 0.55 } }));
    const live = await getExchangeRatesWithCache(db, now);
    expect(live.source).toBe('live');
    expect(live.rates).toMatchObject({ USD: 0.15, CNY: 1, PLN: 0.55 });
    expect(live.rates.EUR).toBeGreaterThan(0);
    expect((await getExchangeRatesWithCache(db, now)).source).toBe('cache');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const later = new Date('2026-05-12T00:00:00Z');
    for (const payload of [{ rates: {} }, { rates: { USD: 0 } }, { base: 'EUR', rates: { USD: 1.2 } }]) {
      fetchMock.mockResolvedValueOnce(Response.json(payload));
      expect(await getExchangeRatesWithCache(db, later)).toMatchObject({
        source: 'cache', fetchedAt: now.toISOString(), rates: { USD: 0.15 },
      });
    }
  });

  it('bounds exchange-rate downloads by UTF-8 bytes and cancels oversized streams', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ rates: { USD: 0.15 }, note: '元'.repeat(90000) })));
      },
      cancel,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(stream));
    const rates = await getExchangeRatesWithCache(new MockD1Database());
    expect(rates.source).toBe('fallback');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('F-01: an invalid lunar auto_advance subscription is isolated and does not abort the scheduler run', async () => {
    const db = new MockD1Database();
    const env = await seedSchedulerEnv(db);
    await upsertChannel(db, 'notifyx', true, { apiKey: 'notifyx-key-123456' }, '2026-01-01T00:00:00.000Z');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Legacy/corrupted row: lunar billing date outside the supported 1900-2100 table -> advance throws.
    await createSubscription(
      db,
      makeSub({
        id: 'bad-lunar',
        name: 'Bad Lunar',
        calendarType: 'lunar',
        nextBillingDate: '1899-12-31',
        reminderOffsetsDays: [0],
      }),
    );
    // Healthy subscription: 2 days overdue daily auto_advance, due today after catch-up, offset_0 armed.
    await createSubscription(
      db,
      makeSub({
        id: 'good-daily',
        name: 'Good Daily',
        intervalUnit: 'day',
        nextBillingDate: '2026-05-08',
        amount: 20,
        reminderOffsetsDays: [0],
      }),
    );

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
    const run = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));

    expect(run.status).toBe('ok');
    expect(run.checkedCount).toBe(2);
    expect(run.autoRenewedCount).toBe(1);
    expect(run.sentCount).toBe(1);
    expect(run.reason).toContain('bad-lunar');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalled();

    const payments = await listAllPayments(db);
    expect(payments).toHaveLength(2);
    expect(payments.every((p) => p.subscriptionId === 'good-daily')).toBe(true);
    expect(payments.every((p) => p.kind === 'auto')).toBe(true);

    // Bad subscription was left untouched (still active/overdue) for later repair.
    const bad = await getSubscriptionById(db, 'bad-lunar');
    expect(bad?.nextBillingDate).toBe('1899-12-31');
    const good = await getSubscriptionById(db, 'good-daily');
    expect(good?.nextBillingDate).toBe('2026-05-10');

    const runs = await listSchedulerRuns(db);
    expect(runs.items).toHaveLength(1);
    expect(runs.items[0].status).toBe('ok');
    expect(runs.items[0].reason).toContain('bad-lunar');
  });

  it('F-03: auto-advance CAS skips payments when another writer changed nextBillingDate first', async () => {
    const db = new MockD1Database();
    await createSubscription(db, makeSub({ id: 'sub-cas', nextBillingDate: '2026-03-10', amount: 30 }));

    // Simulate a concurrent renewal/user edit landing first (no auto payments should be backfilled).
    await db
      .prepare('UPDATE subscriptions SET next_billing_date = ? WHERE id = ?')
      .bind('2026-05-10', 'sub-cas')
      .run();

    const won = await applyAutoAdvanceInDb(
      db,
      'sub-cas',
      '2026-03-10',
      '2026-05-10',
      '2026-05-10T01:00:00.000Z',
      [
        {
          kind: 'auto',
          amount: 30,
          currency: 'CNY',
          periodStart: '2026-03-10',
          periodEnd: '2026-04-10',
        },
        {
          kind: 'auto',
          amount: 30,
          currency: 'CNY',
          periodStart: '2026-04-10',
          periodEnd: '2026-05-10',
        },
      ],
      'Asia/Shanghai',
    );

    expect(won).toBe(false);
    expect(await listAllPayments(db)).toHaveLength(0);
    expect((await getSubscriptionById(db, 'sub-cas'))?.nextBillingDate).toBe('2026-05-10');
  });

  it('F-03: winning auto-advance CAS stamps each auto payment paidAt at local noon of its period start', async () => {
    const db = new MockD1Database();
    await createSubscription(db, makeSub({ id: 'sub-cas-win', nextBillingDate: '2026-03-10', amount: 30 }));

    const won = await applyAutoAdvanceInDb(
      db,
      'sub-cas-win',
      '2026-03-10',
      '2026-05-10',
      '2026-05-10T01:00:00.000Z',
      [
        { kind: 'auto', amount: 30, currency: 'CNY', periodStart: '2026-03-10', periodEnd: '2026-04-10' },
        { kind: 'auto', amount: 30, currency: 'CNY', periodStart: '2026-04-10', periodEnd: '2026-05-10' },
      ],
      'Asia/Shanghai',
    );
    expect(won).toBe(true);

    const payments = (await listAllPayments(db)).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    expect(payments).toHaveLength(2);
    expect(payments[0]).toMatchObject({
      kind: 'auto',
      periodStart: '2026-03-10',
      periodEnd: '2026-04-10',
      paidAt: '2026-03-10T04:00:00.000Z',
      createdAt: '2026-05-10T01:00:00.000Z',
    });
    expect(payments[1]).toMatchObject({
      periodStart: '2026-04-10',
      paidAt: '2026-04-10T04:00:00.000Z',
    });
    expect((await getSubscriptionById(db, 'sub-cas-win'))?.nextBillingDate).toBe('2026-05-10');
  });

  it('F-03: concurrent scheduler runs advance at most once via CAS and write each auto payment exactly once', async () => {
    const db = new MockD1Database();
    const env = await seedSchedulerEnv(db, 'Asia/Tokyo', '23');
    await createSubscription(
      db,
      makeSub({
        id: 'sub-conc-cas',
        intervalUnit: 'day',
        nextBillingDate: '2026-05-08',
        amount: 100,
      }),
    );

    const now = new Date('2026-05-10T14:00:00.000Z');
    const [r1, r2] = await Promise.all([runScheduler(env, now), runScheduler(env, now)]);
    expect([r1.autoRenewedCount, r2.autoRenewedCount].sort((a, b) => a - b)).toEqual([0, 1]);
    expect([r1.status, r2.status]).toEqual(['ok', 'ok']);

    const payments = await listAllPayments(db);
    expect(payments).toHaveLength(2);
    expect(payments.map((p) => p.periodStart).sort()).toEqual(['2026-05-08', '2026-05-09']);
    expect(payments.every((p) => p.kind === 'auto' && p.subscriptionId === 'sub-conc-cas')).toBe(true);
    expect((await getSubscriptionById(db, 'sub-conc-cas'))?.nextBillingDate).toBe('2026-05-10');
  });

  it('F-09: catch-up auto payments are stamped from their period dates and attributed to those months', async () => {
    const db = new MockD1Database();
    const env = await seedSchedulerEnv(db);
    await createSubscription(
      db,
      makeSub({ id: 'sub-catchup', nextBillingDate: '2026-02-15', amount: 30 }),
    );

    const run = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(run.autoRenewedCount).toBe(1);
    expect(run.status).toBe('ok');

    const payments = (await listAllPayments(db)).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
    expect(payments.map((p) => ({ start: p.periodStart, end: p.periodEnd, paidAt: p.paidAt }))).toEqual([
      { start: '2026-02-15', end: '2026-03-15', paidAt: '2026-02-15T04:00:00.000Z' },
      { start: '2026-03-15', end: '2026-04-15', paidAt: '2026-03-15T04:00:00.000Z' },
      { start: '2026-04-15', end: '2026-05-15', paidAt: '2026-04-15T04:00:00.000Z' },
    ]);

    // On 2026-05-10 (Asia/Shanghai), none of the Feb/Mar/Apr catch-up payments count as May spend.
    const spent = computeActualSpentInTimezone(
      payments,
      new Date('2026-05-10T01:00:00.000Z'),
      'Asia/Shanghai',
      'CNY',
    );
    expect(spent.actualSpentThisMonth).toBe(0);
    expect(spent.actualSpentThisYear).toBe(90);
  });

  it('F-02: resuming a paused auto_advance subscription re-anchors to the first future cycle without backfilling', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-10T01:00:00.000Z'));
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });
    await upsertChannel(db, 'notifyx', true, { apiKey: 'notifyx-key-123456' }, '2026-01-01T00:00:00.000Z');

    // Created while overdue (2 months); creating must NOT re-anchor by itself (catch-up semantics
    // for newly-created auto_advance subs are unchanged) and must not create payments yet.
    const createRes = await jsonRequest<{ subscription: { id: string; nextBillingDate: string } }>(
      env,
      '/api/subscriptions',
      {
        method: 'POST',
        cookie,
        body: {
          name: 'Paused Auto',
          status: 'active',
          renewalPolicy: 'auto_advance',
          calendarType: 'solar',
          intervalValue: 1,
          intervalUnit: 'month',
          nextBillingDate: '2026-03-10',
          amount: 30,
          reminderOffsetsDays: [0],
        },
      },
    );
    expect(createRes.status).toBe(201);
    const subId = createRes.body.subscription.id;
    expect(createRes.body.subscription.nextBillingDate).toBe('2026-03-10');

    const pause = await jsonRequest<{ subscription: { status: string; nextBillingDate: string } }>(
      env,
      `/api/subscriptions/${subId}`,
      { method: 'PATCH', cookie, body: { status: 'paused' } },
    );
    expect(pause.status).toBe(200);
    expect(pause.body.subscription.nextBillingDate).toBe('2026-03-10');
    expect(await listAllPayments(db)).toHaveLength(0);

    // Resuming after the paused period re-anchors to the first cycle on/after today (2026-05-10)
    // without creating any auto payments for the paused months.
    const resume = await jsonRequest<{
      subscription: { status: string; nextBillingDate: string; overdueAcknowledgedAt: string | null };
    }>(env, `/api/subscriptions/${subId}`, { method: 'PATCH', cookie, body: { status: 'active' } });
    expect(resume.status).toBe(200);
    expect(resume.body.subscription.status).toBe('active');
    expect(resume.body.subscription.nextBillingDate).toBe('2026-05-10');
    expect(resume.body.subscription.overdueAcknowledgedAt).toBeNull();

    const paymentsAfterResume = await listAllPayments(db);
    expect(paymentsAfterResume).toHaveLength(0);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
    const run = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(run.autoRenewedCount).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the offset_0 reminder, no auto backfill
    expect(await listAllPayments(db)).toHaveLength(0);
  });

  it('F-02: switching an overdue active subscription to auto_advance re-anchors without backfill; manual resume keeps overdue date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-10T01:00:00.000Z'));
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });

    // (a) Long-overdue manual subscription switched to auto_advance -> re-anchored, no backfill.
    const manualRes = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Switch To Auto',
        status: 'active',
        renewalPolicy: 'manual_renew',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        nextBillingDate: '2026-02-10',
        amount: 30,
      },
    });
    const switchId = manualRes.body.subscription.id;
    const switched = await jsonRequest<{ subscription: { renewalPolicy: string; nextBillingDate: string } }>(
      env,
      `/api/subscriptions/${switchId}`,
      { method: 'PATCH', cookie, body: { renewalPolicy: 'auto_advance' } },
    );
    expect(switched.status).toBe(200);
    expect(switched.body.subscription.renewalPolicy).toBe('auto_advance');
    expect(switched.body.subscription.nextBillingDate).toBe('2026-05-10');

    const run = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(run.autoRenewedCount).toBe(0);
    expect(await listAllPayments(db)).toHaveLength(0);

    // (b) Paused manual subscription resumed -> overdue date preserved (no silent re-anchor).
    const manual2 = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Paused Manual',
        status: 'paused',
        renewalPolicy: 'manual_renew',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        nextBillingDate: '2026-03-10',
        amount: 12,
      },
    });
    const manual2Id = manual2.body.subscription.id;
    const resumed = await jsonRequest<{
      subscription: { status: string; nextBillingDate: string; daysRemaining: number };
    }>(env, `/api/subscriptions/${manual2Id}`, { method: 'PATCH', cookie, body: { status: 'active' } });
    expect(resumed.status).toBe(200);
    expect(resumed.body.subscription.nextBillingDate).toBe('2026-03-10');
    expect(resumed.body.subscription.daysRemaining).toBeLessThan(0);
  });

  it('F-09: renew persists paidAt at local noon of the paid date, rejects future dates, and attributes spend by local month', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-11T01:00:00.000Z')); // 09:00 Asia/Shanghai
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.frankfurter.dev')) {
        return new Response(JSON.stringify({ base: 'CNY', rates: { USD: 0.14 } }), { status: 200 });
      }
      return new Response('ok', { status: 200 });
    });

    const createRes = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Renew PaidAt',
        status: 'active',
        renewalPolicy: 'manual_renew',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        nextBillingDate: '2026-05-20',
        amount: 50,
        currency: 'CNY',
      },
    });
    const subId = createRes.body.subscription.id;

    // Future paidAt is rejected.
    const future = await jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
      body: { paidAt: '2026-05-12' },
    });
    expect(future.status).toBe(400);
    expect(future.body.code).toBe('VALIDATION_ERROR');
    expect(await listAllPayments(db)).toHaveLength(0);
    expect((await getSubscriptionById(db, subId))?.nextBillingDate).toBe('2026-05-20');

    // paidAt in a previous month: persisted as local noon, so spend lands in April, not May.
    const renewRes = await jsonRequest<{
      subscription: { nextBillingDate: string };
      payment: { paidAt: string; periodStart: string; periodEnd: string };
    }>(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
      body: { paidAt: '2026-04-20', note: 'Paid late April' },
    });
    expect(renewRes.status).toBe(200);
    expect(renewRes.body.subscription.nextBillingDate).toBe('2026-06-20');
    expect(renewRes.body.payment).toMatchObject({
      paidAt: '2026-04-20T04:00:00.000Z',
      periodStart: '2026-05-20',
      periodEnd: '2026-06-20',
    });
    const storedPayments = await listPaymentsBySubscription(db, subId);
    expect(storedPayments[0].paidAt).toBe('2026-04-20T04:00:00.000Z');

    const dash = await jsonRequest<{ actualSpentThisMonth: number; actualSpentThisYear: number }>(
      env,
      '/api/dashboard',
      { cookie },
    );
    expect(dash.status).toBe(200);
    expect(dash.body.actualSpentThisMonth).toBe(0);
    expect(dash.body.actualSpentThisYear).toBe(50);

    // Today's paidAt: local noon in the configured timezone.
    const create2 = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Renew Today',
        nextBillingDate: '2026-05-20',
        amount: 25,
      },
    });
    const todayRenew = await jsonRequest<{ payment: { paidAt: string } }>(
      env,
      `/api/subscriptions/${create2.body.subscription.id}/renew`,
      { method: 'POST', cookie, body: { paidAt: '2026-05-11' } },
    );
    expect(todayRenew.status).toBe(200);
    expect(todayRenew.body.payment.paidAt).toBe('2026-05-11T04:00:00.000Z');
  });

  it('F-09: local-noon paidAt conversion follows the configured timezone (America/New_York)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-11T12:00:00.000Z')); // 08:00 EDT
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'America/New_York', digestHour: 9 });

    const createRes = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'NY Sub', nextBillingDate: '2026-05-20', amount: 10 },
    });
    const subId = createRes.body.subscription.id;

    // Today in New York is 2026-05-11; 2026-05-12 is future there even though UTC is already past it.
    const future = await jsonRequest(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
      body: { paidAt: '2026-05-12' },
    });
    expect(future.status).toBe(400);

    const ok = await jsonRequest<{ payment: { paidAt: string } }>(
      env,
      `/api/subscriptions/${subId}/renew`,
      { method: 'POST', cookie, body: { paidAt: '2026-05-11' } },
    );
    expect(ok.status).toBe(200);
    expect(ok.body.payment.paidAt).toBe('2026-05-11T16:00:00.000Z');
  });

  it('F-04: renew returns 409 CONFLICT and writes no payment when nextBillingDate changed before the CAS update', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-11T01:00:00.000Z'));
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });

    const createRes = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'Concurrent Renew', nextBillingDate: '2026-05-20', amount: 40 },
    });
    const subId = createRes.body.subscription.id;

    // Simulate a competing writer changing nextBillingDate after this request read the row but
    // before its CAS UPDATE executes.
    const originalPrepare = db.prepare.bind(db);
    let injected = false;
    db.prepare = ((query: string) => {
      const stmt = originalPrepare(query);
      const normalized = query.replace(/\s+/g, ' ').trim();
      if (!injected && normalized.startsWith('UPDATE subscriptions SET next_billing_date = ?')) {
        injected = true;
        void originalPrepare('UPDATE subscriptions SET next_billing_date = ? WHERE id = ?')
          .bind('2099-01-01', subId)
          .run();
      }
      return stmt;
    }) as MockD1Database['prepare'];

    const res = await jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
      body: { paidAt: '2026-05-11', note: 'first' },
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONFLICT');
    expect(injected).toBe(true);
    expect(await listAllPayments(db)).toHaveLength(0);
    // The concurrent writer's date is preserved; the losing renew neither overwrote it nor wrote a payment.
    expect((await getSubscriptionById(db, subId))?.nextBillingDate).toBe('2099-01-01');
  });

  it('F-04: renewSubscriptionInDb reports conflict/not-activated states without inserting payments', async () => {
    const db = new MockD1Database();
    await createSubscription(db, makeSub({ id: 'sub-ren', renewalPolicy: 'manual_renew', nextBillingDate: '2026-05-20' }));
    const basePayment = {
      id: 'pay-1',
      subscriptionId: 'sub-ren',
      paidAt: '2026-05-11T04:00:00.000Z',
      amount: 10,
      currency: 'CNY',
      kind: 'manual' as const,
      periodStart: '2026-05-20',
      periodEnd: '2026-06-20',
      note: '',
      createdAt: '2026-05-11T01:00:00.000Z',
    };

    const conflict = await renewSubscriptionInDb(
      db,
      'sub-ren',
      '2026-04-20', // stale expected date
      '2026-06-20',
      '2026-05-11T01:00:00.000Z',
      basePayment,
    );
    expect(conflict.status).toBe('conflict');
    expect(await listAllPayments(db)).toHaveLength(0);
    expect((await getSubscriptionById(db, 'sub-ren'))?.nextBillingDate).toBe('2026-05-20');

    await db
      .prepare('UPDATE subscriptions SET status = ? WHERE id = ?')
      .bind('paused', 'sub-ren')
      .run();
    const inactive = await renewSubscriptionInDb(
      db,
      'sub-ren',
      '2026-05-20',
      '2026-06-20',
      '2026-05-11T01:00:00.000Z',
      basePayment,
    );
    expect(inactive.status).toBe('not_active');
    expect(await listAllPayments(db)).toHaveLength(0);

    const missing = await renewSubscriptionInDb(
      db,
      'no-such-sub',
      '2026-05-20',
      '2026-06-20',
      '2026-05-11T01:00:00.000Z',
      basePayment,
    );
    expect(missing.status).toBe('not_found');
  });

  it('BE-01: renew batch is atomic — a failing payment insert rolls the date CAS back', async () => {
    const db = new MockD1Database();
    const seedPayment = {
      id: 'pay-dup',
      subscriptionId: 'sub-atomic-renew',
      paidAt: '2026-04-20T04:00:00.000Z',
      amount: 10,
      currency: 'CNY',
      kind: 'initial' as const,
      periodStart: '2026-04-20',
      periodEnd: '2026-05-20',
      note: '',
      createdAt: '2026-04-20T04:00:00.000Z',
    };
    await createSubscription(
      db,
      makeSub({ id: 'sub-atomic-renew', renewalPolicy: 'manual_renew', nextBillingDate: '2026-05-20' }),
      seedPayment,
    );

    // Reuse the same payment primary key so the second statement of the batch fails.
    await expect(
      renewSubscriptionInDb(
        db,
        'sub-atomic-renew',
        '2026-05-20',
        '2026-06-20',
        '2026-05-20T01:00:00.000Z',
        {
          ...seedPayment,
          id: 'pay-dup',
          kind: 'manual',
          periodStart: '2026-05-20',
          periodEnd: '2026-06-20',
          createdAt: '2026-05-20T01:00:00.000Z',
        },
      ),
    ).rejects.toThrow();

    // Neither half of the batch persisted: date unchanged and only the seeded payment exists.
    expect((await getSubscriptionById(db, 'sub-atomic-renew'))?.nextBillingDate).toBe('2026-05-20');
    expect(await listPaymentsBySubscription(db, 'sub-atomic-renew')).toHaveLength(1);
  });

  it('BE-03: re-anchoring on resume rejects a resulting date outside 1900–2100', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-10T01:00:00.000Z'));
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });

    const createRes = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Huge Interval',
        status: 'paused',
        renewalPolicy: 'auto_advance',
        nextBillingDate: '2020-01-01',
        intervalValue: 1000,
        intervalUnit: 'year',
      },
    });
    expect(createRes.status).toBe(201);
    const subId = createRes.body.subscription.id;

    const patch = await jsonRequest<{ code?: string; error?: string }>(
      env,
      `/api/subscriptions/${subId}`,
      { method: 'PATCH', cookie, body: { status: 'active' } },
    );
    expect(patch.status).toBe(400);
    expect(patch.body.code).toBe('VALIDATION_ERROR');
    expect((await getSubscriptionById(db, subId))?.nextBillingDate).toBe('2020-01-01');
  });

  it('validates lunar/solar date ranges at write time (create, PATCH, renew)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-10T01:00:00.000Z'));
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });

    const post = (body: Record<string, unknown>) =>
      jsonRequest<{ code?: string }>(env, '/api/subscriptions', { method: 'POST', cookie, body });

    // Lunar: 1900-01-01 and 1899-12-31 are before the lunar table base (1900-01-31); >2100 unsupported.
    for (const nextBillingDate of ['1899-12-31', '1900-01-01', '2101-01-01']) {
      const res = await post({ name: 'Bad Lunar', calendarType: 'lunar', nextBillingDate });
      expect(res.status, `lunar ${nextBillingDate}`).toBe(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }
    // Solar range sanity.
    for (const nextBillingDate of ['1899-12-31', '2101-01-01']) {
      const res = await post({ name: 'Bad Solar', calendarType: 'solar', nextBillingDate });
      expect(res.status, `solar ${nextBillingDate}`).toBe(400);
    }
    // Lunar startDate out of range is rejected too.
    const badStart = await post({
      name: 'Bad Lunar Start',
      calendarType: 'lunar',
      nextBillingDate: '2026-06-01',
      startDate: '1900-01-01',
    });
    expect(badStart.status).toBe(400);

    // Valid lunar edge boundary is accepted (1900-01-31 is 正月初一 in the table).
    const validLunar = await post({
      name: 'Edge Lunar',
      calendarType: 'lunar',
      nextBillingDate: '1900-01-31',
      reminderOffsetsDays: [],
    });
    expect(validLunar.status).toBe(201);

    // PATCH: out-of-range date rejected; switching a solar sub to lunar checks the effective date.
    const solarSub = await post({ name: 'Solar Sub', nextBillingDate: '2026-06-01' });
    expect(solarSub.status).toBe(201);
    const subId = (solarSub.body as unknown as { subscription: { id: string } }).subscription.id;
    const patch = (body: Record<string, unknown>) =>
      jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}`, {
        method: 'PATCH',
        cookie,
        body,
      });

    expect((await patch({ nextBillingDate: '1899-12-31' })).status).toBe(400);
    expect((await patch({ nextBillingDate: '2101-01-01' })).status).toBe(400);
  });

  it('switching solar->lunar checks the effective date; out-of-range lunar date rejected', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-10T01:00:00.000Z'));
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });

    const created = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'Solar Edge', nextBillingDate: '1900-01-15' },
    });
    expect(created.status).toBe(201); // valid solar date, outside lunar table
    const subId = created.body.subscription.id;

    const switchToLunar = await jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}`, {
      method: 'PATCH',
      cookie,
      body: { calendarType: 'lunar' },
    });
    expect(switchToLunar.status).toBe(400);
    expect(switchToLunar.body.code).toBe('VALIDATION_ERROR');

    // Patching notes without touching dates is still allowed on legacy/edge dates.
    const notesOnly = await jsonRequest(env, `/api/subscriptions/${subId}`, {
      method: 'PATCH',
      cookie,
      body: { notes: 'note only' },
    });
    expect(notesOnly.status).toBe(200);
  });

  it('rejects renew paidAt outside the supported range and renewals that advance past 2100', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-10T01:00:00.000Z'));
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });

    const created = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'End Of Range', nextBillingDate: '2100-12-01', amount: 10 },
    });
    expect(created.status).toBe(201);
    const subId = created.body.subscription.id;

    const paidTooEarly = await jsonRequest(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
      body: { paidAt: '1899-12-31' },
    });
    expect(paidTooEarly.status).toBe(400);

    // paidAt defaults to today, periodStart anchors at 2100-12-01 -> 2101-01-01 is out of range.
    const past2100 = await jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
      body: { paidAt: '2026-05-10' },
    });
    expect(past2100.status).toBe(400);
    expect(past2100.body.code).toBe('VALIDATION_ERROR');
    expect(await listAllPayments(db)).toHaveLength(0);
  });

  it('LOW: payment listing is ordered deterministically with an id tiebreaker', async () => {
    const db = new MockD1Database();
    await createSubscription(db, makeSub({ id: 'sub-order', renewalPolicy: 'manual_renew' }));
    const insert = db.prepare(
      `INSERT INTO payment_records (id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids = ['pay-a', 'pay-b', 'pay-c'];
    for (let i = 0; i < ids.length; i++) {
      await insert
        .bind(
          ids[i],
          'sub-order',
          '2026-05-10T04:00:00.000Z',
          10,
          'CNY',
          'auto',
          `2026-0${i + 1}-10`,
          `2026-0${i + 2}-10`,
          '',
          '2026-05-10T01:00:00.000Z',
        )
        .run();
    }
    const all = await listAllPayments(db);
    expect(all.map((p) => p.id)).toEqual(['pay-c', 'pay-b', 'pay-a']);
    const bySub = await listPaymentsBySubscription(db, 'sub-order');
    expect(bySub.map((p) => p.id)).toEqual(['pay-c', 'pay-b', 'pay-a']);
  });

  it('LOW: overdue subscriptions get an [Overdue] title for manual test notifications too', () => {
    const sub = makeSub({
      id: 'sub-overdue-title',
      name: 'Overdue Title',
      renewalPolicy: 'manual_renew',
      nextBillingDate: '2026-05-08',
    });
    expect(buildSubscriptionNotificationMessage(sub, -2).title).toBe('[Overdue] Overdue Title');
    expect(
      buildSubscriptionNotificationMessage(sub, -2, {
        kind: 'overdue',
        bucket: 1,
        ruleKey: 'overdue',
        dedupeKey: 'x',
        daysRemaining: -2,
      }).title,
    ).toBe('[Overdue] Overdue Title');
    expect(buildSubscriptionNotificationMessage(sub, 0).title).toBe('[Due Today] Overdue Title');
    expect(buildSubscriptionNotificationMessage(sub, 3).title).toBe('[Upcoming] Overdue Title');
  });

  it('BE-08: same-ms double renew/auto-advance cannot insert duplicate payments; PATCH is CAS-protected', async () => {
    // Same-ms manual renew: second caller loses the CAS but its conditional INSERT would match the
    // winner's row; compensation removes its payment id so only one payment exists.
    const db = new MockD1Database();
    await createSubscription(db, makeSub({ id: 'sub-same-ms', renewalPolicy: 'manual_renew', nextBillingDate: '2026-05-20' }));
    const now = '2026-05-20T01:00:00.000Z';
    const makePayment = (id: string) => ({
      id,
      subscriptionId: 'sub-same-ms',
      paidAt: now,
      amount: 10,
      currency: 'CNY',
      kind: 'manual' as const,
      periodStart: '2026-05-20',
      periodEnd: '2026-06-20',
      note: '',
      createdAt: now,
    });
    const first = await renewSubscriptionInDb(db, 'sub-same-ms', '2026-05-20', '2026-06-20', now, makePayment('pay-a'));
    expect(first.status).toBe('ok');
    const second = await renewSubscriptionInDb(db, 'sub-same-ms', '2026-05-20', '2026-06-20', now, makePayment('pay-b'));
    expect(second.status).toBe('conflict');
    const payments = await listPaymentsBySubscription(db, 'sub-same-ms');
    expect(payments).toHaveLength(1);
    expect(payments[0]?.id).toBe('pay-a');

    // Same-ms auto-advance double submission behaves the same way.
    const autoDb = new MockD1Database();
    await createSubscription(
      autoDb,
      makeSub({ id: 'sub-auto-ms', renewalPolicy: 'auto_advance', nextBillingDate: '2026-05-20' }),
    );
    const drafts = [
      { periodStart: '2026-05-20', periodEnd: '2026-06-20', amount: 10, currency: 'CNY' },
    ];
    const won1 = await applyAutoAdvanceInDb(autoDb, 'sub-auto-ms', '2026-05-20', '2026-06-20', now, drafts);
    const won2 = await applyAutoAdvanceInDb(autoDb, 'sub-auto-ms', '2026-05-20', '2026-06-20', now, drafts);
    expect(won1).toBe(true);
    expect(won2).toBe(false);
    expect(await listPaymentsBySubscription(autoDb, 'sub-auto-ms')).toHaveLength(1);

    // PATCH CAS: a concurrent writer that changes updated_at makes the PATCH return 409 and not
    // overwrite the other writer's row.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-11T01:00:00.000Z'));
    const patchDb = new MockD1Database();
    const env: Bindings = { DB: patchDb };
    const { cookie } = await setupAdmin(env, { timezone: 'Asia/Shanghai', digestHour: 9 });
    const created = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'Patch CAS', nextBillingDate: '2026-06-01' },
    });
    const subId = created.body.subscription.id;
    const originalPrepare = patchDb.prepare.bind(patchDb);
    let injected = false;
    patchDb.prepare = ((query: string) => {
      const stmt = originalPrepare(query);
      const normalized = query.replace(/\s+/g, ' ').trim();
      if (!injected && normalized.startsWith('UPDATE subscriptions SET name = ?')) {
        injected = true;
        void originalPrepare("UPDATE subscriptions SET name = ?, updated_at = ? WHERE id = ?")
          .bind('Other Writer', '2099-01-01T00:00:00.000Z', subId)
          .run();
      }
      return stmt;
    }) as MockD1Database['prepare'];
    const patchRes = await jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}`, {
      method: 'PATCH',
      cookie,
      body: { name: 'My Rename' },
    });
    expect(injected).toBe(true);
    expect(patchRes.status).toBe(409);
    expect(patchRes.body.code).toBe('CONFLICT');
    expect((await getSubscriptionById(patchDb, subId))?.name).toBe('Other Writer');

    // Notes limit is a uniform 2000 for create/edit/restore (legacy-size notes remain editable).
    const notesRes = await jsonRequest<{ subscription: { notes: string } }>(env, `/api/subscriptions/${subId}`, {
      method: 'PATCH',
      cookie,
      body: { notes: 'n'.repeat(1800) },
    });
    expect(notesRes.status).toBe(200);
    expect(notesRes.body.subscription.notes).toHaveLength(1800);
  });
});
