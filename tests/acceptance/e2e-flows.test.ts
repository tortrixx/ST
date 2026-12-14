import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/worker/app';
import type { Bindings } from '../../src/worker/env';
import { runScheduler } from '../../src/worker/scheduler';
import { resetTestDnsResolver, usePublicTestDnsResolver } from '../worker/dns-fixture';
import { MockD1Database } from '../worker/mock-d1';

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0].trim();
}

async function jsonRequest<T = unknown>(
  env: Bindings,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{ status: number; headers: Headers; body: T }> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) {
    headers.Cookie = options.cookie;
  }
  let bodyStr: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
    bodyStr = JSON.stringify(options.body);
  }
  const res = await app.request(
    `http://localhost${path}`,
    {
      method: options.method ?? 'GET',
      headers,
      body: bodyStr,
    },
    env,
  );
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as T) : ({} as T);
  return { status: res.status, headers: res.headers, body: parsed };
}

async function setupAdminAndLogin(
  env: Bindings,
  overrides: {
    username?: string;
    password?: string;
    timezone?: string;
    digestHour?: number | null;
    defaultCurrency?: string;
  } = {},
): Promise<string> {
  const res = await jsonRequest<{ ok: boolean; username: string }>(env, '/api/auth/setup', {
    method: 'POST',
    body: {
      username: overrides.username ?? 'admin',
      password: overrides.password ?? 'StrongPass!123',
      timezone: overrides.timezone ?? 'Asia/Shanghai',
      digestHour: overrides.digestHour !== undefined ? overrides.digestHour : 9,
      defaultCurrency: overrides.defaultCurrency ?? 'CNY',
    },
  });
  expect(res.status).toBe(201);
  const cookie = extractCookiePair(res.headers.get('set-cookie'));
  expect(cookie).toContain('substracker_session=');
  return cookie;
}

describe('Black-Box Acceptance & Security Regression Flows', () => {
  let db: MockD1Database;
  let env: Bindings;

  beforeEach(() => {
    usePublicTestDnsResolver();
    vi.useFakeTimers({ toFake: ['Date'] });
    // 2026-05-10 09:00:00 Asia/Shanghai == 2026-05-10T01:00:00.000Z
    vi.setSystemTime(new Date('2026-05-10T01:00:00.000Z'));
    db = new MockD1Database();
    env = { DB: db };
  });

  afterEach(() => {
    vi.useRealTimers();
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  it('1. End-to-end onboarding, single-use setup (409), login/logout, and 401 enforcement', async () => {
    // Initial session requires setup
    const initialSession = await jsonRequest<{ authenticated: boolean; setupRequired: boolean }>(
      env,
      '/api/auth/session',
    );
    expect(initialSession.status).toBe(200);
    expect(initialSession.body).toEqual({ authenticated: false, setupRequired: true });

    // Protected endpoints reject unauthenticated access
    const unauthDash = await jsonRequest(env, '/api/dashboard');
    expect(unauthDash.status).toBe(401);

    // First setup succeeds and issues session cookie
    const setupCookie = await setupAdminAndLogin(env, {
      username: 'owner',
      password: 'MyInitialPassword1!',
    });

    const authedSession = await jsonRequest<{
      authenticated: boolean;
      setupRequired: boolean;
      username?: string;
    }>(env, '/api/auth/session', { cookie: setupCookie });
    expect(authedSession.status).toBe(200);
    expect(authedSession.body).toEqual({
      authenticated: true,
      setupRequired: false,
      username: 'owner',
    });

    // Second setup attempt must be rejected with 409 Conflict
    const secondSetup = await jsonRequest<{ code?: string }>(env, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'attacker', password: 'AttackPassword1!' },
    });
    expect(secondSetup.status).toBe(409);
    expect(secondSetup.body.code).toBe('ALREADY_SETUP');

    // Logout clears session; subsequent protected route returns 401
    const logoutRes = await jsonRequest<{ ok: boolean }>(env, '/api/auth/logout', {
      method: 'POST',
      cookie: setupCookie,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    const clearedCookie = extractCookiePair(logoutRes.headers.get('set-cookie'));
    const afterLogoutDash = await jsonRequest(env, '/api/dashboard', { cookie: clearedCookie });
    expect(afterLogoutDash.status).toBe(401);

    const sessionAfterLogout = await jsonRequest<{ authenticated: boolean; setupRequired: boolean }>(
      env,
      '/api/auth/session',
      { cookie: clearedCookie },
    );
    expect(sessionAfterLogout.body).toEqual({ authenticated: false, setupRequired: false });

    // Invalid login fails with 401; valid login restores access
    const badLogin = await jsonRequest(env, '/api/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'WrongPassword' },
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await jsonRequest<{ ok: boolean; username: string }>(env, '/api/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'MyInitialPassword1!' },
    });
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.body).toEqual({ ok: true, username: 'owner' });

    const freshCookie = extractCookiePair(goodLogin.headers.get('set-cookie'));
    const subsRes = await jsonRequest<{ items: unknown[]; total: number }>(env, '/api/subscriptions', {
      cookie: freshCookie,
    });
    expect(subsRes.status).toBe(200);
    expect(subsRes.body.total).toBe(0);
  });

  it('2. Full subscription journey: dashboard MRR/ARR, pause/resume & Cron exclusion, manual renew, payment delete without rollback, cascade delete', async () => {
    const cookie = await setupAdminAndLogin(env, {
      timezone: 'Asia/Shanghai',
      digestHour: 9,
      defaultCurrency: 'CNY',
    });

    // Enable a channel to observe Cron behavior when paused vs active
    await jsonRequest(env, '/api/channels/notifyx', {
      method: 'PUT',
      cookie,
      body: { enabled: true, config: { apiKey: 'notifyx-journey-key-001' } },
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.frankfurter.dev')) {
        return new Response(JSON.stringify({ base: 'CNY', rates: { USD: 0.14, EUR: 0.13 } }), {
          status: 200,
        });
      }
      return new Response('{"ok":true}', { status: 200 });
    });

    // Today is 2026-05-10. Create a subscription due today (offset 0) in USD (28 USD / month -> 200 CNY/mo)
    const createRes = await jsonRequest<{
      subscription: { id: string; nextBillingDate: string; status: string };
    }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Linear Team',
        category: 'Productivity',
        status: 'active',
        renewalPolicy: 'manual_renew',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        startDate: '2026-04-10',
        nextBillingDate: '2026-05-10',
        amount: 28,
        currency: 'USD',
        reminderOffsetsDays: [7, 3, 1, 0],
        overdueRepeatHours: 4,
        recordInitialPayment: true,
      },
    });
    expect(createRes.status).toBe(201);
    const subId = createRes.body.subscription.id;

    // Dashboard reflects normalized MRR/ARR & dueWithin7Days
    const dashActive = await jsonRequest<{
      mrrNormalized: number;
      arrNormalized: number;
      actualSpentThisMonth: number;
      counts: { active: number; paused: number; dueWithin7Days: number };
    }>(env, '/api/dashboard', { cookie });
    expect(dashActive.status).toBe(200);
    expect(dashActive.body.mrrNormalized).toBeCloseTo(200, 2);
    expect(dashActive.body.arrNormalized).toBeCloseTo(2400, 2);
    expect(dashActive.body.actualSpentThisMonth).toBeCloseTo(200, 2);
    expect(dashActive.body.counts).toMatchObject({
      active: 1,
      paused: 0,
      dueWithin7Days: 1,
    });

    // Pause subscription: excluded from MRR/ARR, upcoming counts, Cron reminders, and renew (409)
    const pauseRes = await jsonRequest<{ subscription: { status: string } }>(
      env,
      `/api/subscriptions/${subId}`,
      {
        method: 'PATCH',
        cookie,
        body: { status: 'paused' },
      },
    );
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.subscription.status).toBe('paused');

    const dashPaused = await jsonRequest<{
      mrrNormalized: number;
      arrNormalized: number;
      counts: { active: number; paused: number; dueWithin7Days: number };
    }>(env, '/api/dashboard', { cookie });
    expect(dashPaused.body.mrrNormalized).toBe(0);
    expect(dashPaused.body.arrNormalized).toBe(0);
    expect(dashPaused.body.counts).toMatchObject({
      active: 0,
      paused: 1,
      dueWithin7Days: 0,
    });

    const cronWhilePaused = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(cronWhilePaused.checkedCount).toBe(0);
    expect(cronWhilePaused.sentCount).toBe(0);

    const renewWhilePaused = await jsonRequest(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
    });
    expect(renewWhilePaused.status).toBe(409);

    // Resume subscription, acknowledge overdue (after advancing clock 1 day), then manual renew clears overdueAcknowledgedAt
    const resumeRes = await jsonRequest<{ subscription: { status: string } }>(
      env,
      `/api/subscriptions/${subId}`,
      {
        method: 'PATCH',
        cookie,
        body: { status: 'active' },
      },
    );
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.subscription.status).toBe('active');

    // Advance to 2026-05-11 08:55 Asia/Shanghai (next civil day, still within 24h JWT session)
    vi.setSystemTime(new Date('2026-05-11T00:55:00.000Z'));
    const ackRes = await jsonRequest<{ subscription: { overdueAcknowledgedAt: string | null } }>(
      env,
      `/api/subscriptions/${subId}/acknowledge`,
      { method: 'POST', cookie },
    );
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.subscription.overdueAcknowledgedAt).toBeTruthy();

    const renewRes = await jsonRequest<{
      subscription: { nextBillingDate: string; overdueAcknowledgedAt: string | null };
      payment: { id: string; kind: string; periodStart: string; periodEnd: string };
    }>(env, `/api/subscriptions/${subId}/renew`, {
      method: 'POST',
      cookie,
      body: { paidAt: '2026-05-11', note: 'Manual renewal' },
    });
    expect(renewRes.status).toBe(200);
    expect(renewRes.body.payment.kind).toBe('manual');
    expect(renewRes.body.payment.periodStart).toBe('2026-05-11');
    expect(renewRes.body.payment.periodEnd).toBe('2026-06-11');
    expect(renewRes.body.subscription.nextBillingDate).toBe('2026-06-11');
    expect(renewRes.body.subscription.overdueAcknowledgedAt).toBeNull();

    // Deleting payment record does NOT roll back nextBillingDate
    const delPayRes = await jsonRequest<{ ok: boolean }>(
      env,
      `/api/subscriptions/${subId}/payments/${renewRes.body.payment.id}`,
      { method: 'DELETE', cookie },
    );
    expect(delPayRes.status).toBe(200);

    const detailAfterPayDel = await jsonRequest<{
      subscription: { nextBillingDate: string };
      payments: Array<{ id: string; kind: string }>;
    }>(env, `/api/subscriptions/${subId}`, { cookie });
    expect(detailAfterPayDel.status).toBe(200);
    expect(detailAfterPayDel.body.subscription.nextBillingDate).toBe('2026-06-11');
    expect(detailAfterPayDel.body.payments).toHaveLength(1);
    expect(detailAfterPayDel.body.payments[0].kind).toBe('initial');

    // HoldToDelete (DELETE /api/subscriptions/:id) cascades payment records
    const deleteSubRes = await jsonRequest<{ ok: boolean }>(env, `/api/subscriptions/${subId}`, {
      method: 'DELETE',
      cookie,
    });
    expect(deleteSubRes.status).toBe(200);

    const afterDeleteGet = await jsonRequest(env, `/api/subscriptions/${subId}`, { cookie });
    expect(afterDeleteGet.status).toBe(404);

    const dashAfterDelete = await jsonRequest<{
      mrrNormalized: number;
      actualSpentThisMonth: number;
      counts: { active: number };
    }>(env, '/api/dashboard', { cookie });
    expect(dashAfterDelete.body.mrrNormalized).toBe(0);
    expect(dashAfterDelete.body.actualSpentThisMonth).toBe(0);
    expect(dashAfterDelete.body.counts.active).toBe(0);
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('3. Cron & Dual-Track invariants: due-day offset_0 before auto_advance, idempotent catch-up, overdueRepeatHours & acknowledge', async () => {
    const cookie = await setupAdminAndLogin(env, {
      timezone: 'Asia/Shanghai',
      digestHour: 9,
      defaultCurrency: 'CNY',
    });

    await jsonRequest(env, '/api/channels/notifyx', {
      method: 'PUT',
      cookie,
      body: { enabled: true, config: { apiKey: 'notifyx-cron-key-002' } },
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));

    // (A) Subscription due TODAY (2026-05-10) with renewalPolicy = 'auto_advance'
    const autoDueTodayRes = await jsonRequest<{ subscription: { id: string } }>(
      env,
      '/api/subscriptions',
      {
        method: 'POST',
        cookie,
        body: {
          name: 'Auto Due Today',
          status: 'active',
          renewalPolicy: 'auto_advance',
          calendarType: 'solar',
          intervalValue: 1,
          intervalUnit: 'month',
          nextBillingDate: '2026-05-10',
          amount: 45,
          currency: 'CNY',
          reminderOffsetsDays: [3, 0],
        },
      },
    );
    const autoDueTodayId = autoDueTodayRes.body.subscription.id;

    // Run scheduler on due day at digestHour=9 (2026-05-10T01:00:00Z):
    // Must fire offset_0 WITHOUT advancing nextBillingDate or writing auto payment.
    const dueDayRun = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(dueDayRun.inWindow).toBe(true);
    expect(dueDayRun.matchedCount).toBe(1);
    expect(dueDayRun.sentCount).toBe(1);
    expect(dueDayRun.autoRenewedCount).toBe(0);

    const dueDaySub = await jsonRequest<{
      subscription: { nextBillingDate: string };
      payments: unknown[];
    }>(env, `/api/subscriptions/${autoDueTodayId}`, { cookie });
    expect(dueDaySub.body.subscription.nextBillingDate).toBe('2026-05-10');
    expect(dueDaySub.body.payments).toHaveLength(0);

    const dueDayLogs = await jsonRequest<{
      items: Array<{ subscriptionId: string; ruleKey: string; status: string }>;
    }>(env, '/api/logs/deliveries?limit=10', { cookie });
    expect(dueDayLogs.body.items[0]).toMatchObject({
      subscriptionId: autoDueTodayId,
      ruleKey: 'offset_0',
      status: 'sent',
    });

    // (B) Subscription 2 cycles overdue (nextBillingDate = 2026-03-10, today = 2026-05-10) with auto_advance
    const autoCatchupRes = await jsonRequest<{ subscription: { id: string } }>(
      env,
      '/api/subscriptions',
      {
        method: 'POST',
        cookie,
        body: {
          name: 'Auto Catchup Sub',
          status: 'active',
          renewalPolicy: 'auto_advance',
          calendarType: 'solar',
          intervalValue: 1,
          intervalUnit: 'month',
          nextBillingDate: '2026-03-10',
          amount: 30,
          currency: 'CNY',
          reminderOffsetsDays: [0],
        },
      },
    );
    const autoCatchupId = autoCatchupRes.body.subscription.id;

    // First run catches up 2 cycles (Mar->Apr, Apr->May) -> lands on 2026-05-10 and fires offset_0 on 2026-05-10!
    const catchupRun1 = await runScheduler(env, new Date('2026-05-10T01:00:00.000Z'));
    expect(catchupRun1.autoRenewedCount).toBe(1);

    const catchupAfterRun1 = await jsonRequest<{
      subscription: { nextBillingDate: string };
      payments: Array<{ kind: string; periodStart: string; periodEnd: string }>;
    }>(env, `/api/subscriptions/${autoCatchupId}`, { cookie });
    expect(catchupAfterRun1.body.subscription.nextBillingDate).toBe('2026-05-10');
    expect(catchupAfterRun1.body.payments).toHaveLength(2);
    expect(catchupAfterRun1.body.payments.every((p) => p.kind === 'auto')).toBe(true);

    // Second run at same time must be idempotent: NO duplicate auto payments, and offset_0 is deduped
    const catchupRun2 = await runScheduler(env, new Date('2026-05-10T01:15:00.000Z'));
    expect(catchupRun2.autoRenewedCount).toBe(0);
    expect(catchupRun2.sentCount).toBe(0);
    expect(catchupRun2.dedupedCount).toBeGreaterThanOrEqual(1);

    const catchupAfterRun2 = await jsonRequest<{ payments: unknown[] }>(
      env,
      `/api/subscriptions/${autoCatchupId}`,
      { cookie },
    );
    expect(catchupAfterRun2.body.payments).toHaveLength(2);

    // (C) Overdue manual_renew subscription with overdueRepeatHours = 4 triggers OUTSIDE digestHour and stops after acknowledge
    const overdueSubRes = await jsonRequest<{ subscription: { id: string } }>(
      env,
      '/api/subscriptions',
      {
        method: 'POST',
        cookie,
        body: {
          name: 'Overdue Hourly Sub',
          status: 'active',
          renewalPolicy: 'manual_renew',
          calendarType: 'solar',
          intervalValue: 1,
          intervalUnit: 'month',
          nextBillingDate: '2026-05-08',
          amount: 99,
          currency: 'CNY',
          reminderOffsetsDays: [],
          overdueRepeatHours: 4,
        },
      },
    );
    const overdueId = overdueSubRes.body.subscription.id;

    // Run at 14:00 Asia/Shanghai (2026-05-10T06:00:00Z), i.e. after digestHour=9: the digest window
    // stays open for the rest of the local day, but overdue reminders still fire outside it.
    const callsBeforeOverdue = fetchSpy.mock.calls.length;
    const overdueOutsideDigest = await runScheduler(env, new Date('2026-05-10T06:00:00.000Z'));
    expect(overdueOutsideDigest.inWindow).toBe(true);
    expect(overdueOutsideDigest.sentCount).toBe(1);
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeOverdue + 1);

    // Acknowledge overdue via HTTP API -> stops future overdueRepeatHours reminders even in next 4h bucket
    const ackRes = await jsonRequest(env, `/api/subscriptions/${overdueId}/acknowledge`, {
      method: 'POST',
      cookie,
    });
    expect(ackRes.status).toBe(200);

    const afterAckRun = await runScheduler(env, new Date('2026-05-10T10:00:00.000Z'));
    expect(afterAckRun.sentCount).toBe(0);
    expect(fetchSpy.mock.calls.length).toBe(callsBeforeOverdue + 1);
  });

  it('4. Security, SSRF, secret masking, Bearer third-party notify, and safe backup/replace restore', async () => {
    const cookie = await setupAdminAndLogin(env, {
      username: 'secadmin',
      password: 'VerySecurePassword!99',
      timezone: 'UTC',
      digestHour: 8,
      defaultCurrency: 'USD',
    });

    // (A) SSRF protection across private/loopback/metadata/local targets
    const ssrfCases = [
      { channel: 'webhook', payload: { enabled: true, config: { url: 'http://127.0.0.1/hook', method: 'POST' } } },
      { channel: 'webhook', payload: { enabled: true, config: { url: 'http://169.254.169.254/latest/meta-data', method: 'POST' } } },
      { channel: 'webhook', payload: { enabled: true, config: { url: 'http://localhost/hook', method: 'POST' } } },
      { channel: 'gotify', payload: { enabled: true, config: { serverUrl: 'http://10.0.0.5:8080', appToken: 'tok' } } },
      { channel: 'bark', payload: { enabled: true, config: { serverUrl: 'http://[::1]:8080', deviceKey: 'dev' } } },
      { channel: 'ntfy', payload: { enabled: true, config: { serverUrl: 'https://internal.local/topic', topic: 't' } } },
    ];
    for (const tc of ssrfCases) {
      const res = await jsonRequest<{ code?: string }>(env, `/api/channels/${tc.channel}`, {
        method: 'PUT',
        cookie,
        body: tc.payload,
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('SSRF_BLOCKED');
    }

    // (B) Masked "********" preserves existing secret on channel update
    const tgSecret = '77777:ORIGINAL_TELEGRAM_TOKEN_XYZ';
    const saveTg = await jsonRequest<{
      channel: { config: Record<string, unknown>; hasSecret: Record<string, boolean> };
    }>(env, '/api/channels/telegram', {
      method: 'PUT',
      cookie,
      body: {
        enabled: true,
        config: { chatId: '111222', botToken: tgSecret },
      },
    });
    expect(saveTg.status).toBe(200);
    expect(saveTg.body.channel.config.botToken).toBe('********');
    expect(saveTg.body.channel.hasSecret.botToken).toBe(true);

    // Update non-secret field while sending masked "********"
    const updateTg = await jsonRequest<{
      channel: { config: Record<string, unknown>; hasSecret: Record<string, boolean> };
    }>(env, '/api/channels/telegram', {
      method: 'PUT',
      cookie,
      body: {
        enabled: true,
        config: { chatId: '999888', botToken: '********' },
      },
    });
    expect(updateTg.status).toBe(200);
    expect(updateTg.body.channel.config.chatId).toBe('999888');
    expect(updateTg.body.channel.config.botToken).toBe('********');

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

    // Verify original botToken was preserved by triggering /test and checking outgoing Telegram endpoint
    const testTg = await jsonRequest<{ ok: boolean }>(env, '/api/channels/telegram/test', {
      method: 'POST',
      cookie,
    });
    expect(testTg.status).toBe(200);
    expect(testTg.body.ok).toBe(true);
    const lastFetchUrl = String(fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1][0]);
    expect(decodeURIComponent(lastFetchUrl)).toContain(tgSecret);

    // (C) Third-party /api/notify rejects ?token= query param and accepts Bearer rotated via POST /api/settings/third-party-token
    const tok1Res = await jsonRequest<{ token: string; hasThirdPartyToken: boolean }>(
      env,
      '/api/settings/third-party-token',
      { method: 'POST', cookie },
    );
    expect(tok1Res.status).toBe(200);
    expect(tok1Res.body.hasThirdPartyToken).toBe(true);
    const token1 = tok1Res.body.token;
    expect(token1.length).toBeGreaterThan(16);

    const queryTokenRejected = await jsonRequest(
      env,
      `/api/notify?token=${encodeURIComponent(token1)}`,
      {
        method: 'POST',
        body: { title: 'Test', message: 'Should fail' },
      },
    );
    expect(queryTokenRejected.status).toBe(401);

    const bearerOk = await jsonRequest<{ ok: boolean; sentCount: number }>(env, '/api/notify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}` },
      body: { title: 'Deploy', message: 'Release v1.0' },
    });
    expect(bearerOk.status).toBe(200);
    expect(bearerOk.body).toMatchObject({ ok: true, sentCount: 1 });

    // Rotate token -> old token rejected, new token accepted
    const tok2Res = await jsonRequest<{ token: string }>(
      env,
      '/api/settings/third-party-token',
      { method: 'POST', cookie },
    );
    const token2 = tok2Res.body.token;
    expect(token2).not.toBe(token1);

    const oldTokenRejected = await jsonRequest(env, '/api/notify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token1}` },
      body: { message: 'Old token' },
    });
    expect(oldTokenRejected.status).toBe(401);

    const newTokenAccepted = await jsonRequest<{ ok: boolean; sentCount: number }>(env, '/api/notify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token2}` },
      body: { message: 'New token' },
    });
    expect(newTokenAccepted.status).toBe(200);
    expect(newTokenAccepted.body.sentCount).toBe(1);

    // (D) Backup never exposes auth hashes/secrets and restore mode='replace' atomically restores state
    const subARes = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Backed Up Sub',
        category: 'Infra',
        status: 'active',
        renewalPolicy: 'manual_renew',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        nextBillingDate: '2026-06-01',
        amount: 15,
        currency: 'USD',
        recordInitialPayment: true,
      },
    });
    const subAId = subARes.body.subscription.id;

    const backupRes = await app.request(
      'http://localhost/api/backup',
      { headers: { Cookie: cookie } },
      env,
    );
    expect(backupRes.status).toBe(200);
    const backupRaw = await backupRes.text();

    // Must never contain auth secrets or raw channel secrets by default
    expect(backupRaw).not.toContain('admin_password_hash');
    expect(backupRaw).not.toContain('jwt_secret');
    expect(backupRaw).not.toContain('third_party_token_hash');
    expect(backupRaw).not.toContain('pbkdf2_sha256');
    expect(backupRaw).not.toContain(tgSecret);

    const backupPayload = JSON.parse(backupRaw) as {
      subscriptions: Array<{ id: string }>;
      payments: Array<{ id: string }>;
    };
    expect(backupPayload.subscriptions).toHaveLength(1);
    expect(backupPayload.payments).toHaveLength(1);

    // Mutate state after taking backup: add a second subscription and delete the first
    await jsonRequest(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'Transient Post-Backup Sub',
        nextBillingDate: '2026-07-01',
        amount: 50,
      },
    });
    await jsonRequest(env, `/api/subscriptions/${subAId}`, {
      method: 'DELETE',
      cookie,
    });

    const listBeforeRestore = await jsonRequest<{ items: Array<{ name: string }> }>(
      env,
      '/api/subscriptions',
      { cookie },
    );
    expect(listBeforeRestore.body.items.map((s) => s.name)).toEqual(['Transient Post-Backup Sub']);

    // Replace restore atomically reverts state to backup snapshot
    const restoreRes = await jsonRequest<{
      ok: boolean;
      mode: string;
      restored: { subscriptions: number; payments: number };
    }>(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { backup: backupPayload, mode: 'replace' },
    });
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body).toMatchObject({
      ok: true,
      mode: 'replace',
      restored: { subscriptions: 1, payments: 1 },
    });

    const listAfterRestore = await jsonRequest<{
      items: Array<{ id: string; name: string }>;
    }>(env, '/api/subscriptions', { cookie });
    expect(listAfterRestore.body.items).toHaveLength(1);
    expect(listAfterRestore.body.items[0]).toMatchObject({
      id: subAId,
      name: 'Backed Up Sub',
    });

    const paymentsAfterRestore = await jsonRequest<{ items: unknown[] }>(
      env,
      `/api/subscriptions/${subAId}/payments`,
      { cookie },
    );
    expect(paymentsAfterRestore.body.items).toHaveLength(1);
  });
});
