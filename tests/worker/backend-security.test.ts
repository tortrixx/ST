import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { app } from '../../src/worker/app';
import {
  getRawSettingsMap,
  insertDeliveryLog,
  insertSchedulerRun,
  listAllPayments,
  listSubscriptions,
  upsertSettings,
} from '../../src/worker/db/repositories';
import type { Bindings } from '../../src/worker/env';
import { resetRateLimitsForTests } from '../../src/worker/rate-limit';
import { CONTENT_SECURITY_POLICY, MAX_JSON_BODY_BYTES } from '../../src/worker/http';
import { resetTestDnsResolver, usePublicTestDnsResolver } from './dns-fixture';
import { extractCookiePair, jsonRequest, setupAdmin } from './http-fixture';
import { MockD1Database } from './mock-d1';

type AnyRecord = Record<string, any>;

function validBackup(): AnyRecord {
  return {
    version: 4,
    exportedAt: '2026-05-10T00:00:00.000Z',
    settings: { timezone: 'UTC', digestHour: 9, defaultCurrency: 'USD' },
    subscriptions: [
      {
        id: 'sub-restore-1',
        name: 'Restored Sub',
        category: 'Tools',
        status: 'active',
        renewalPolicy: 'manual_renew',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        endOfMonth: false,
        startDate: null,
        nextBillingDate: '2026-06-01',
        amount: 10,
        currency: 'USD',
        reminderOffsetsDays: [7, 3, 1, 0],
        overdueRepeatHours: null,
        overdueAcknowledgedAt: null,
        notes: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    payments: [
      {
        id: 'pay-restore-1',
        subscriptionId: 'sub-restore-1',
        paidAt: '2026-05-01T04:00:00.000Z',
        amount: 10,
        currency: 'USD',
        kind: 'manual',
        periodStart: '2026-05-01',
        periodEnd: '2026-06-01',
        note: '',
        createdAt: '2026-05-01T04:00:00.000Z',
      },
    ],
    channels: [
      {
        id: 'telegram',
        enabled: true,
        config: { chatId: '123', botToken: 'secret-token' },
        updatedAt: '2026-05-01T00:00:00.000Z',
      },
    ],
  };
}

describe('Backend security regressions: atomic setup, sessions/logout, pagination, restore validation, validation & hardening', () => {
  beforeEach(() => {
    usePublicTestDnsResolver();
    resetRateLimitsForTests();
  });

  afterEach(() => {
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  it('AUTH-01: setup writes credentials+marker in a single batch; a failed write leaves no partial state and can be retried', async () => {
    const db = new MockD1Database();
    let failedBatchCalls = 0;
    const failingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async () => {
            failedBatchCalls += 1;
            throw new Error('simulated D1 write failure');
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as D1Database;

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed = await jsonRequest<{ error: string; code: string }>(
      { DB: failingDb },
      '/api/auth/setup',
      {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.10' },
        body: { username: 'admin', password: 'password123' },
      },
    );
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: 'Internal Server Error', code: 'INTERNAL_ERROR' });
    expect(failed.text).not.toContain('simulated D1 write failure');
    expect(failedBatchCalls).toBe(1);
    expect(errorSpy).toHaveBeenCalled();

    // No partial setup_completed / admin_password_hash rows may survive a failed atomic batch.
    const mapAfterFailure = await getRawSettingsMap(db);
    expect(mapAfterFailure.size).toBe(0);

    // Retry succeeds using exactly one batch; login works afterwards.
    let observedBatches = 0;
    const countingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async (statements: D1PreparedStatement[]) => {
            observedBatches += 1;
            return db.batch(statements);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as unknown as D1Database;
    const env: Bindings = { DB: countingDb };
    const ok = await jsonRequest<{ ok: boolean; username: string }>(env, '/api/auth/setup', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.10' },
      body: { username: 'admin', password: 'password123' },
    });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ ok: true, username: 'admin' });
    expect(observedBatches).toBe(1);

    const map = await getRawSettingsMap(db);
    expect(map.get('setup_completed')).toBe('true');
    expect(map.get('admin_password_hash')).toContain('pbkdf2_sha256');

    const login = await jsonRequest(env, '/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.10' },
      body: { username: 'admin', password: 'password123' },
    });
    expect(login.status).toBe(200);
  });

  it('AUTH-01: setup_completed without admin_password_hash is incomplete everywhere and repairable via setup', async () => {
    const db = new MockD1Database();
    await upsertSettings(
      db,
      [
        ['setup_completed', 'true'],
        ['timezone', 'UTC'],
      ],
      '2026-01-01T00:00:00.000Z',
    );
    const env: Bindings = { DB: db };

    const session = await jsonRequest(env, '/api/auth/session');
    expect(session.status).toBe(200);
    expect(session.body).toEqual({ authenticated: false, setupRequired: true });

    const login = await jsonRequest<{ code?: string }>(env, '/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.11' },
      body: { username: 'admin', password: 'password123' },
    });
    expect(login.status).toBe(409);
    expect(login.body.code).toBe('SETUP_REQUIRED');

    const dash = await jsonRequest(env, '/api/dashboard');
    expect(dash.status).toBe(401);

    const setup = await jsonRequest<{ ok: boolean; username: string }>(env, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'owner', password: 'password123' },
    });
    expect(setup.status).toBe(201);
    expect(setup.body.username).toBe('owner');
    const cookie = extractCookiePair(setup.headers.get('set-cookie'));

    // Session issued by the repairing setup call is immediately valid.
    const session2 = await jsonRequest(env, '/api/auth/session', { cookie });
    expect(session2.body).toEqual({ authenticated: true, setupRequired: false, username: 'owner' });

    // Pre-existing rows are preserved by INSERT OR IGNORE (timezone stays UTC).
    const settings = await jsonRequest<{ timezone: string; setupCompleted: boolean }>(
      env,
      '/api/settings',
      { cookie },
    );
    expect(settings.body).toMatchObject({ timezone: 'UTC', setupCompleted: true });
  });

  it('AUTH-01: BOOTSTRAP_ADMIN_PASSWORD repairs a setup_completed-without-hash partial state', async () => {
    const db = new MockD1Database();
    await upsertSettings(db, [['setup_completed', 'true']], '2026-01-01T00:00:00.000Z');
    const env: Bindings = {
      DB: db,
      BOOTSTRAP_ADMIN_PASSWORD: 'boot-password-123',
      BOOTSTRAP_ADMIN_USERNAME: 'root',
    };

    const session = await jsonRequest(env, '/api/auth/session');
    expect(session.body).toEqual({ authenticated: false, setupRequired: false });

    const map = await getRawSettingsMap(db);
    expect(map.get('admin_password_hash')).toContain('pbkdf2_sha256');
    expect(map.get('admin_username')).toBe('root');
    expect(map.get('setup_completed')).toBe('true');

    const login = await jsonRequest(env, '/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.12' },
      body: { username: 'root', password: 'boot-password-123' },
    });
    expect(login.status).toBe(200);
  });

  it('AUTH-01/BE-07: orphan admin_password_hash without setup_completed is repairable via setup', async () => {
    const db = new MockD1Database();
    await upsertSettings(
      db,
      [
        ['admin_password_hash', 'pbkdf2_sha256$100000$00$00'],
        ['admin_username', 'ghost'],
      ],
      '2026-01-01T00:00:00.000Z',
    );
    const env: Bindings = { DB: db };

    const session = await jsonRequest(env, '/api/auth/session');
    expect(session.body).toEqual({ authenticated: false, setupRequired: true });

    const setup = await jsonRequest<{ ok: boolean; username: string }>(env, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'owner', password: 'password123' },
    });
    expect(setup.status).toBe(201);
    expect(setup.body.username).toBe('owner');

    const map = await getRawSettingsMap(db);
    expect(map.get('admin_username')).toBe('owner');
    expect(map.get('setup_completed')).toBe('true');
    expect(map.get('admin_password_hash')).not.toBe('pbkdf2_sha256$100000$00$00');

    const login = await jsonRequest(env, '/api/auth/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.13' },
      body: { username: 'owner', password: 'password123' },
    });
    expect(login.status).toBe(200);
  });

  it('SESSION-01: malformed session cookie yields 401/unauthenticated instead of 500', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie: validCookie } = await setupAdmin(env);
    const badCookie = 'substracker_session=%E0%A4%A';

    const settings = await jsonRequest(env, '/api/settings', { cookie: badCookie });
    expect(settings.status).toBe(401);
    const dash = await jsonRequest(env, '/api/dashboard', { cookie: badCookie });
    expect(dash.status).toBe(401);
    const session = await jsonRequest(env, '/api/auth/session', { cookie: badCookie });
    expect(session.status).toBe(200);
    expect(session.body).toEqual({ authenticated: false, setupRequired: false });

    // A malformed unrelated cookie does not prevent parsing a valid session cookie.
    const mixed = await jsonRequest(env, '/api/settings', {
      cookie: `other=%E0%A4%A; ${validCookie}`,
    });
    expect(mixed.status).toBe(200);
  });

  it('logout revokes all existing sessions when authenticated and is a safe no-op when unauthenticated', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie: setupCookie, username, password } = await setupAdmin(env);

    const login = () =>
      jsonRequest(env, '/api/auth/login', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.13' },
        body: { username, password },
      });
    const loginA = await login();
    const loginB = await login();
    expect(loginA.status).toBe(200);
    expect(loginB.status).toBe(200);
    const cookieA = extractCookiePair(loginA.headers.get('set-cookie'));
    const cookieB = extractCookiePair(loginB.headers.get('set-cookie'));

    const secretBefore = (await getRawSettingsMap(db)).get('jwt_secret');

    // Unauthenticated logouts (bogus or missing cookie) must not rotate jwt_secret / revoke sessions.
    const bogusLogout = await jsonRequest(env, '/api/auth/logout', {
      method: 'POST',
      cookie: 'substracker_session=not-a-jwt',
    });
    expect(bogusLogout.status).toBe(200);
    expect((await getRawSettingsMap(db)).get('jwt_secret')).toBe(secretBefore);
    const missingLogout = await jsonRequest(env, '/api/auth/logout', { method: 'POST' });
    expect(missingLogout.status).toBe(200);
    expect((await getRawSettingsMap(db)).get('jwt_secret')).toBe(secretBefore);
    expect((await jsonRequest(env, '/api/settings', { cookie: cookieA })).status).toBe(200);

    // Authenticated logout rotates jwt_secret and clears the cookie.
    const logout = await jsonRequest(env, '/api/auth/logout', {
      method: 'POST',
      cookie: cookieA,
    });
    expect(logout.status).toBe(200);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    const secretAfter = (await getRawSettingsMap(db)).get('jwt_secret');
    expect(secretAfter).not.toBe(secretBefore);

    // Every prior session (including the other login and setup cookie) is revoked.
    for (const cookie of [setupCookie, cookieA, cookieB]) {
      const res = await jsonRequest(env, '/api/settings', { cookie });
      expect(res.status).toBe(401);
    }

    // Fresh login works with the new secret.
    const relogin = await login();
    expect(relogin.status).toBe(200);
    const freshCookie = extractCookiePair(relogin.headers.get('set-cookie'));
    expect((await jsonRequest(env, '/api/settings', { cookie: freshCookie })).status).toBe(200);
  });

  it('F-05: composite (timestamp,id) cursors paginate tied delivery logs and scheduler runs without duplicates or gaps', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    const tieTs = '2026-05-10T01:00:00.000Z';
    for (let i = 1; i <= 7; i++) {
      await insertDeliveryLog(db, {
        id: `log-0${i}`,
        runId: null,
        subscriptionId: null,
        ruleKey: 'offset_0',
        channelId: 'notifyx',
        status: 'sent',
        errorMessage: '',
        responseExcerpt: 'ok',
        createdAt: tieTs,
      });
    }
    await insertDeliveryLog(db, {
      id: 'log-new',
      runId: null,
      subscriptionId: null,
      ruleKey: 'overdue',
      channelId: 'notifyx',
      status: 'failed',
      errorMessage: '',
      responseExcerpt: '',
      createdAt: '2026-05-10T02:00:00.000Z',
    });
    await insertDeliveryLog(db, {
      id: 'log-old',
      runId: null,
      subscriptionId: null,
      ruleKey: 'overdue',
      channelId: 'notifyx',
      status: 'sent',
      errorMessage: '',
      responseExcerpt: '',
      createdAt: '2026-05-10T00:00:00.000Z',
    });

    const logIds: string[] = [];
    let cursor: string | null = null;
    let firstNextBefore: string | null = null;
    for (let page = 0; page < 10; page++) {
      const query = cursor
        ? `/api/logs/deliveries?limit=3&before=${encodeURIComponent(cursor)}`
        : '/api/logs/deliveries?limit=3';
      const res = await jsonRequest<{
        items: Array<{ id: string }>;
        nextBefore: string | null;
        hasMore: boolean;
      }>(env, query, { cookie });
      expect(res.status).toBe(200);
      logIds.push(...res.body.items.map((item) => item.id));
      if (page === 0) firstNextBefore = res.body.nextBefore;
      if (!res.body.hasMore) {
        expect(res.body.nextBefore).toBeNull();
        break;
      }
      expect(res.body.nextBefore).toBeTruthy();
      cursor = res.body.nextBefore;
    }
    expect(logIds).toEqual([
      'log-new',
      'log-07',
      'log-06',
      'log-05',
      'log-04',
      'log-03',
      'log-02',
      'log-01',
      'log-old',
    ]);
    // API stays opaque: nextBefore is not a raw ISO timestamp.
    expect(firstNextBefore).toBeTruthy();
    expect(firstNextBefore).not.toBe('2026-05-10T01:00:00.000Z');

    // Legacy ISO cursor still accepted: strictly before that timestamp.
    const legacy = await jsonRequest<{ items: Array<{ id: string }> }>(
      env,
      `/api/logs/deliveries?limit=10&before=${encodeURIComponent(tieTs)}`,
      { cookie },
    );
    expect(legacy.status).toBe(200);
    expect(legacy.body.items.map((item) => item.id)).toEqual(['log-old']);

    // Malformed cursor -> 400 VALIDATION_ERROR.
    const badCursor = await jsonRequest(env, '/api/logs/deliveries?before=not-a-cursor', { cookie });
    expect(badCursor.status).toBe(400);

    // Scheduler runs with tied started_at.
    const runTs = '2026-05-10T03:00:00.000Z';
    for (let i = 1; i <= 5; i++) {
      await insertSchedulerRun(db, {
        id: `run-0${i}`,
        startedAt: runTs,
        finishedAt: runTs,
        timezone: 'Asia/Shanghai',
        localHour: 3,
        inWindow: false,
        checkedCount: 0,
        matchedCount: 0,
        dedupedCount: 0,
        sentCount: 0,
        autoRenewedCount: 0,
        status: 'ok',
        reason: '',
      });
    }
    await insertSchedulerRun(db, {
      id: 'run-new',
      startedAt: '2026-05-10T04:00:00.000Z',
      finishedAt: '2026-05-10T04:00:00.000Z',
      timezone: 'Asia/Shanghai',
      localHour: 4,
      inWindow: false,
      checkedCount: 0,
      matchedCount: 0,
      dedupedCount: 0,
      sentCount: 0,
      autoRenewedCount: 0,
      status: 'ok',
      reason: '',
    });

    const runIds: string[] = [];
    cursor = null;
    for (let page = 0; page < 10; page++) {
      const query = cursor
        ? `/api/logs/scheduler?limit=2&before=${encodeURIComponent(cursor)}`
        : '/api/logs/scheduler?limit=2';
      const res = await jsonRequest<{
        items: Array<{ id: string }>;
        nextBefore: string | null;
        hasMore: boolean;
      }>(env, query, { cookie });
      expect(res.status).toBe(200);
      runIds.push(...res.body.items.map((item) => item.id));
      if (!res.body.hasMore) break;
      cursor = res.body.nextBefore;
    }
    expect(runIds).toEqual(['run-new', 'run-05', 'run-04', 'run-03', 'run-02', 'run-01']);
    expect((await jsonRequest(env, '/api/logs/scheduler?before=bogus', { cookie })).status).toBe(400);
  });

  it('BACKUP-01/F-10: restore rejects malformed rows/settings/version/channels atomically without modifying data', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    // Existing data that must survive every rejected restore.
    const existing = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'Keep Me', nextBillingDate: '2026-06-15', amount: 5 },
    });
    expect(existing.status).toBe(201);

    const cases: Array<{ name: string; mutate: (b: AnyRecord) => void }> = [
      { name: 'missing version', mutate: (b) => delete b.version },
      { name: 'unsupported version 3', mutate: (b) => (b.version = 3) },
      { name: 'invalid exportedAt', mutate: (b) => (b.exportedAt = 'yesterday') },
      { name: 'missing settings', mutate: (b) => delete b.settings },
      { name: 'settings not object', mutate: (b) => (b.settings = 'UTC') },
      { name: 'invalid settings timezone', mutate: (b) => (b.settings.timezone = 'Invalid/Zone') },
      { name: 'unsupported settings currency', mutate: (b) => (b.settings.defaultCurrency = 'XYZ') },
      { name: 'invalid settings digestHour 24', mutate: (b) => (b.settings.digestHour = 24) },
      { name: 'string settings digestHour', mutate: (b) => (b.settings.digestHour = '9') },
      { name: 'missing settings digestHour', mutate: (b) => delete b.settings.digestHour },
      { name: 'subscriptions not array', mutate: (b) => (b.subscriptions = {}) },
      { name: 'subscription not object', mutate: (b) => (b.subscriptions = ['nope']) },
      { name: 'bad subscription currency', mutate: (b) => (b.subscriptions[0].currency = 'XYZ') },
      { name: 'non-string subscription currency', mutate: (b) => (b.subscriptions[0].currency = 1) },
      { name: 'null subscription currency', mutate: (b) => (b.subscriptions[0].currency = null) },
      { name: 'negative subscription amount', mutate: (b) => (b.subscriptions[0].amount = -1) },
      { name: 'string subscription amount', mutate: (b) => (b.subscriptions[0].amount = '10') },
      { name: 'subscription name too long', mutate: (b) => (b.subscriptions[0].name = 'x'.repeat(121)) },
      { name: 'subscription name non-string', mutate: (b) => (b.subscriptions[0].name = 123) },
      { name: 'subscription category non-string', mutate: (b) => (b.subscriptions[0].category = {}) },
      { name: 'null subscription category', mutate: (b) => (b.subscriptions[0].category = null) },
      { name: 'subscription category too long', mutate: (b) => (b.subscriptions[0].category = 'c'.repeat(61)) },
      { name: 'subscription notes non-string', mutate: (b) => (b.subscriptions[0].notes = 5) },
      { name: 'null subscription notes', mutate: (b) => (b.subscriptions[0].notes = null) },
      // Subscription notes are capped at 2000 everywhere (create/edit/restore).
      { name: 'subscription notes too long', mutate: (b) => (b.subscriptions[0].notes = 'n'.repeat(2001)) },
      { name: 'invalid overdueAcknowledgedAt', mutate: (b) => (b.subscriptions[0].overdueAcknowledgedAt = 'soon') },
      { name: 'invalid subscription createdAt', mutate: (b) => (b.subscriptions[0].createdAt = 'bad') },
      { name: 'null subscription createdAt', mutate: (b) => (b.subscriptions[0].createdAt = null) },
      { name: 'invalid subscription updatedAt', mutate: (b) => (b.subscriptions[0].updatedAt = 'bad') },
      { name: 'string endOfMonth', mutate: (b) => (b.subscriptions[0].endOfMonth = 'false') },
      { name: 'null endOfMonth', mutate: (b) => (b.subscriptions[0].endOfMonth = null) },
      { name: 'invalid nextBillingDate', mutate: (b) => (b.subscriptions[0].nextBillingDate = '2025-02-29') },
      { name: 'invalid solar nextBillingDate range', mutate: (b) => (b.subscriptions[0].nextBillingDate = '2101-01-01') },
      { name: 'invalid solar startDate range', mutate: (b) => (b.subscriptions[0].startDate = '1899-12-31') },
      {
        name: 'lunar nextBillingDate outside table',
        mutate: (b) => {
          b.subscriptions[0].calendarType = 'lunar';
          b.subscriptions[0].nextBillingDate = '1899-12-31';
        },
      },
      {
        name: 'lunar startDate outside table',
        mutate: (b) => {
          b.subscriptions[0].calendarType = 'lunar';
          b.subscriptions[0].nextBillingDate = '2025-06-01';
          b.subscriptions[0].startDate = '1900-01-01';
        },
      },
      { name: 'invalid status', mutate: (b) => (b.subscriptions[0].status = 'weird') },
      { name: 'invalid renewalPolicy', mutate: (b) => (b.subscriptions[0].renewalPolicy = 'weird') },
      { name: 'invalid calendarType', mutate: (b) => (b.subscriptions[0].calendarType = 'weird') },
      { name: 'invalid intervalValue', mutate: (b) => (b.subscriptions[0].intervalValue = 0) },
      { name: 'string intervalValue', mutate: (b) => (b.subscriptions[0].intervalValue = '1') },
      { name: 'invalid intervalUnit', mutate: (b) => (b.subscriptions[0].intervalUnit = 'week') },
      { name: 'reminderOffsets not array', mutate: (b) => (b.subscriptions[0].reminderOffsetsDays = 'x') },
      { name: 'null reminderOffsets', mutate: (b) => (b.subscriptions[0].reminderOffsetsDays = null) },
      { name: 'reminderOffsets non-integer', mutate: (b) => (b.subscriptions[0].reminderOffsetsDays = [7, '1']) },
      {
        name: 'too many reminderOffsets',
        mutate: (b) => (b.subscriptions[0].reminderOffsetsDays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
      },
      { name: 'invalid overdueRepeatHours', mutate: (b) => (b.subscriptions[0].overdueRepeatHours = 0) },
      { name: 'string overdueRepeatHours', mutate: (b) => (b.subscriptions[0].overdueRepeatHours = '6') },
      { name: 'duplicate subscription ids', mutate: (b) => b.subscriptions.push(JSON.parse(JSON.stringify(b.subscriptions[0]))) },
      { name: 'payments not array', mutate: (b) => (b.payments = {}) },
      { name: 'payment not object', mutate: (b) => (b.payments = ['nope']) },
      { name: 'invalid payment paidAt', mutate: (b) => (b.payments[0].paidAt = 'not-a-date') },
      { name: 'missing payment paidAt', mutate: (b) => delete b.payments[0].paidAt },
      { name: 'negative payment amount', mutate: (b) => (b.payments[0].amount = -5) },
      { name: 'string payment amount', mutate: (b) => (b.payments[0].amount = '10') },
      { name: 'bad payment currency', mutate: (b) => (b.payments[0].currency = 'ZZZ') },
      { name: 'null payment currency', mutate: (b) => (b.payments[0].currency = null) },
      { name: 'invalid payment kind', mutate: (b) => (b.payments[0].kind = 'weird') },
      { name: 'payment note non-string', mutate: (b) => (b.payments[0].note = {}) },
      { name: 'null payment note', mutate: (b) => (b.payments[0].note = null) },
      { name: 'payment note too long', mutate: (b) => (b.payments[0].note = 'n'.repeat(501)) },
      { name: 'invalid payment createdAt', mutate: (b) => (b.payments[0].createdAt = 'bad') },
      { name: 'null payment createdAt', mutate: (b) => (b.payments[0].createdAt = null) },
      { name: 'invalid payment periodStart', mutate: (b) => (b.payments[0].periodStart = 'bad') },
      { name: 'invalid payment periodEnd', mutate: (b) => (b.payments[0].periodEnd = '2025-02-29') },
      { name: 'payment references missing subscription', mutate: (b) => (b.payments[0].subscriptionId = 'missing-sub') },
      { name: 'duplicate payment ids', mutate: (b) => b.payments.push(JSON.parse(JSON.stringify(b.payments[0]))) },
      { name: 'channels not array', mutate: (b) => (b.channels = 'nope') },
      { name: 'invalid channel id', mutate: (b) => (b.channels[0].id = 'bogus') },
      { name: 'non-boolean channel enabled', mutate: (b) => (b.channels[0].enabled = 'true') },
      { name: 'null channel enabled', mutate: (b) => (b.channels[0].enabled = null) },
      { name: 'channel config not object', mutate: (b) => (b.channels[0].config = []) },
      { name: 'null channel config', mutate: (b) => (b.channels[0].config = null) },
      { name: 'invalid channel updatedAt', mutate: (b) => (b.channels[0].updatedAt = 'bad') },
      {
        name: 'non-boolean channel flag',
        mutate: (b) => {
          b.channels = [
            {
              id: 'bark',
              enabled: true,
              config: { serverUrl: 'https://api.day.app', deviceKey: 'k', isArchive: 'false' },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
          ];
        },
      },
      {
        name: 'channel URL SSRF',
        mutate: (b) => {
          b.channels = [
            {
              id: 'webhook',
              enabled: true,
              config: { url: 'http://127.0.0.1:8080/internal', method: 'POST' },
              updatedAt: '2026-05-01T00:00:00.000Z',
            },
          ];
        },
      },
    ];

    for (const testCase of cases) {
      const backup = validBackup();
      testCase.mutate(backup);
      const res = await jsonRequest<{ code?: string; error?: string }>(env, '/api/restore', {
        method: 'POST',
        cookie,
        body: { backup, mode: 'merge' },
      });
      expect(res.status, `case: ${testCase.name} (${res.text})`).toBe(400);
      if (testCase.name === 'channel URL SSRF') {
        expect(res.body.code, testCase.name).toBe('SSRF_BLOCKED');
      } else {
        expect(res.body.code, testCase.name).toBe('RESTORE_ERROR');
      }
      const subs = await listSubscriptions(db);
      expect(subs.map((s) => s.name), `after ${testCase.name}`).toEqual(['Keep Me']);
      expect(await listAllPayments(db), `after ${testCase.name}`).toHaveLength(0);
    }

    // Replace mode with an orphan payment is also rejected.
    const orphan = validBackup();
    orphan.payments[0].subscriptionId = 'missing-sub';
    const orphanRes = await jsonRequest(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { backup: orphan, mode: 'replace', allowEmpty: true },
    });
    expect(orphanRes.status).toBe(400);

    // A valid restore succeeds and applies validated settings/data.
    const okRes = await jsonRequest<{ ok: boolean; restored: Record<string, number> }>(
      env,
      '/api/restore',
      { method: 'POST', cookie, body: { backup: validBackup(), mode: 'merge' } },
    );
    expect(okRes.status).toBe(200);
    expect(okRes.body.restored).toMatchObject({ subscriptions: 1, payments: 1, channels: 1 });
    const subsAfter = await jsonRequest<{ items: Array<{ name: string; currency: string }> }>(
      env,
      '/api/subscriptions',
      { cookie },
    );
    expect(subsAfter.body.items.map((s) => s.name).sort()).toEqual(['Keep Me', 'Restored Sub']);
    const settings = await jsonRequest<{ timezone: string; defaultCurrency: string }>(
      env,
      '/api/settings',
      { cookie },
    );
    expect(settings.body).toMatchObject({ timezone: 'UTC', defaultCurrency: 'USD' });

    // Backups with notes up to 2000 chars are restorable (uniform 2000 cap for create/edit/restore).
    const legacy = validBackup();
    legacy.subscriptions[0].id = 'sub-legacy-notes';
    legacy.subscriptions[0].name = 'Legacy Notes';
    legacy.subscriptions[0].notes = 'n'.repeat(800);
    legacy.payments = [];
    const legacyRes = await jsonRequest(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { backup: legacy, mode: 'merge' },
    });
    expect(legacyRes.status).toBe(200);
  });

  it('BACKUP-02: allowEmpty must be the strict boolean true to authorize an empty replace restore', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);
    await jsonRequest(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'Keep Me', nextBillingDate: '2026-06-15' },
    });

    const emptyBackup = validBackup();
    emptyBackup.subscriptions = [];
    emptyBackup.payments = [];
    emptyBackup.channels = [];

    for (const allowEmpty of ['true', 1, 'yes', {}, null]) {
      const res = await jsonRequest<{ code?: string }>(env, '/api/restore', {
        method: 'POST',
        cookie,
        body: { backup: emptyBackup, mode: 'replace', allowEmpty },
      });
      expect(res.status, `allowEmpty=${JSON.stringify(allowEmpty)}`).toBe(400);
      expect(res.body.code, `allowEmpty=${JSON.stringify(allowEmpty)}`).toBe('VALIDATION_ERROR');
      expect(await listSubscriptions(db)).toHaveLength(1);
    }

    const refused = await jsonRequest<{ code?: string }>(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { backup: emptyBackup, mode: 'replace', allowEmpty: false },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('RESTORE_ERROR');
    expect(await listSubscriptions(db)).toHaveLength(1);

    const allowed = await jsonRequest<{ ok: boolean }>(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { backup: emptyBackup, mode: 'replace', allowEmpty: true },
    });
    expect(allowed.status).toBe(200);
    expect(await listSubscriptions(db)).toHaveLength(0);
    expect(await listAllPayments(db)).toHaveLength(0);
  });

  it('F-10: malformed legacy DB rows and settings never 500 the dashboard/list/detail endpoints', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.frankfurter.dev')) {
        return new Response(JSON.stringify({ base: 'CNY', rates: { USD: 0.14 } }), { status: 200 });
      }
      return new Response('ok', { status: 200 });
    });

    // Insert a corrupted subscription + payment directly (bypassing API validation).
    await db
      .prepare(
        `INSERT INTO subscriptions (
          id, name, category, status, renewal_policy, calendar_type, interval_value, interval_unit,
          end_of_month, start_date, next_billing_date, amount, currency, reminder_offsets_json,
          overdue_repeat_hours, overdue_acknowledged_at, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        'bad-sub',
        123,
        456,
        'active',
        'manual_renew',
        'solar',
        1,
        'month',
        0,
        null,
        'not-a-date',
        'abc',
        'XYZ',
        'not-json',
        null,
        'bad-ack',
        789,
        'bad-created',
        'bad-updated',
      )
      .run();
    await db
      .prepare(
        `INSERT INTO payment_records (
          id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind('bad-pay', 'bad-sub', 'not-a-date', 'abc', 'XYZ', 'manual', 'x', 'y', 123, 'bad-created')
      .run();

    const dash = await jsonRequest<{
      mrrNormalized: number;
      actualSpentThisMonth: number;
      actualSpentThisYear: number;
      counts: { active: number };
    }>(env, '/api/dashboard', { cookie });
    expect(dash.status).toBe(200);
    expect(dash.body.counts.active).toBe(1);
    expect(dash.body.mrrNormalized).toBe(0);
    expect(dash.body.actualSpentThisMonth).toBe(0);
    expect(dash.body.actualSpentThisYear).toBe(0);

    const list = await jsonRequest<{ items: Array<AnyRecord> }>(env, '/api/subscriptions', { cookie });
    expect(list.status).toBe(200);
    const bad = list.body.items.find((item) => item.id === 'bad-sub');
    expect(bad).toMatchObject({
      name: '123',
      category: '',
      amount: null,
      currency: 'CNY',
      daysRemaining: 0,
      nextReminderDate: null,
      lunarNextBillingDate: null,
    });

    const detail = await jsonRequest<{ subscription: AnyRecord; payments: Array<AnyRecord> }>(
      env,
      '/api/subscriptions/bad-sub',
      { cookie },
    );
    expect(detail.status).toBe(200);
    expect(detail.body.payments).toHaveLength(1);
    expect(detail.body.payments[0]).toMatchObject({
      id: 'bad-pay',
      amount: null,
      currency: 'CNY',
      paidAt: 'not-a-date',
    });

    const paymentList = await jsonRequest(env, '/api/subscriptions/bad-sub/payments', { cookie });
    expect(paymentList.status).toBe(200);

    // Corrupted settings rows fall back to safe defaults instead of 500ing.
    await db.prepare('UPDATE app_settings SET value = ? WHERE key = ?').bind('Invalid/Zone', 'timezone').run();
    await db.prepare('UPDATE app_settings SET value = ? WHERE key = ?').bind('XYZ', 'default_currency').run();
    await db.prepare('UPDATE app_settings SET value = ? WHERE key = ?').bind('weird', 'digest_hour').run();
    const dash2 = await jsonRequest<{ timezone: string; defaultCurrency: string }>(
      env,
      '/api/dashboard',
      { cookie },
    );
    expect(dash2.status).toBe(200);
    expect(dash2.body).toMatchObject({ timezone: 'Asia/Shanghai', defaultCurrency: 'CNY' });
  });

  it('rejects JSON null/non-object/empty bodies with 400 across mutating routes', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    // Setup on a fresh DB with non-object bodies.
    for (const raw of ['null', '[]', '"str"', '123', 'true', '']) {
      const freshDb = new MockD1Database();
      const res = await jsonRequest<{ code?: string }>({ DB: freshDb }, '/api/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.40' },
        rawBody: raw,
      });
      expect(res.status, `setup raw=${JSON.stringify(raw)}`).toBe(400);
      expect(res.body.code).toBe('BAD_REQUEST');
    }

    const created = await jsonRequest<{ subscription: { id: string } }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'JSON Body Sub', nextBillingDate: '2026-06-01' },
    });
    const subId = created.body.subscription.id;

    const tokenRes = await jsonRequest<{ token: string }>(env, '/api/settings/third-party-token', {
      method: 'POST',
      cookie,
    });
    const token = tokenRes.body.token;

    const attempts: Array<{
      name: string;
      path: string;
      method: string;
      raw: string;
      cookie?: string;
      headers?: Record<string, string>;
    }> = [
      { name: 'login null', path: '/api/auth/login', method: 'POST', raw: 'null', headers: { 'CF-Connecting-IP': '198.51.100.41' } },
      { name: 'subscriptions POST null', path: '/api/subscriptions', method: 'POST', raw: 'null', cookie },
      { name: 'subscriptions POST array', path: '/api/subscriptions', method: 'POST', raw: '[]', cookie },
      { name: 'subscriptions PATCH null', path: `/api/subscriptions/${subId}`, method: 'PATCH', raw: 'null', cookie },
      { name: 'renew null', path: `/api/subscriptions/${subId}/renew`, method: 'POST', raw: 'null', cookie },
      { name: 'channel PUT null', path: '/api/channels/telegram', method: 'PUT', raw: 'null', cookie },
      { name: 'channel test null', path: '/api/channels/telegram/test', method: 'POST', raw: 'null', cookie },
      { name: 'settings PATCH array', path: '/api/settings', method: 'PATCH', raw: '[]', cookie },
      { name: 'restore null', path: '/api/restore', method: 'POST', raw: 'null', cookie },
      { name: 'restore string', path: '/api/restore', method: 'POST', raw: '"backup"', cookie },
      { name: 'notify null', path: '/api/notify', method: 'POST', raw: 'null', headers: { Authorization: `Bearer ${token}` } },
      { name: 'notify array', path: '/api/notify', method: 'POST', raw: '[]', headers: { Authorization: `Bearer ${token}` } },
    ];
    for (const attempt of attempts) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(attempt.headers ?? {}),
      };
      const res = await jsonRequest<{ code?: string }>(env, attempt.path, {
        method: attempt.method,
        cookie: attempt.cookie,
        headers,
        rawBody: attempt.raw,
      });
      expect(res.status, attempt.name).toBe(400);
      expect(res.body.code, attempt.name).toBe('BAD_REQUEST');
    }
  });

  it('returns a generic 500 without internal error details and logs the cause', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    const throwing = async (): Promise<never> => {
      throw new Error('SQLITE_BUSY: secret internal detail');
    };
    const failingDb = {
      prepare(query: string) {
        if (!/FROM subscriptions/i.test(query)) {
          return db.prepare(query);
        }
        return {
          bind: () => ({ first: throwing, all: throwing, run: throwing, raw: throwing }),
          first: throwing,
          all: throwing,
          run: throwing,
          raw: throwing,
        };
      },
      batch: (statements: D1PreparedStatement[]) => db.batch(statements),
      exec: (query: string) => db.exec(query),
      dump: () => db.dump(),
      withSession: () => db.withSession(),
    } as unknown as D1Database;

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await jsonRequest<{ error: string; code: string }>(
      { DB: failingDb },
      '/api/subscriptions',
      { cookie },
    );
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Internal Server Error', code: 'INTERNAL_ERROR' });
    expect(res.text).not.toContain('SQLITE_BUSY');
    expect(res.text).not.toContain('secret internal detail');
    expect(errorSpy).toHaveBeenCalled();
    // Security headers are present on error responses too.
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('enforces strict booleans for channel enabled/flags and subscription endOfMonth/recordInitialPayment', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    const badCases: Array<{ name: string; path: string; method: string; body: AnyRecord }> = [
      { name: 'channel enabled string', path: '/api/channels/telegram', method: 'PUT', body: { enabled: 'false', config: { chatId: '1' } } },
      { name: 'channel enabled number', path: '/api/channels/telegram', method: 'PUT', body: { enabled: 1 } },
      { name: 'bark isArchive string', path: '/api/channels/bark', method: 'PUT', body: { enabled: true, config: { isArchive: 'false' } } },
      { name: 'wecom atAll number', path: '/api/channels/wecom', method: 'PUT', body: { enabled: true, config: { atAll: 1 } } },
      { name: 'create endOfMonth string', path: '/api/subscriptions', method: 'POST', body: { name: 'x', nextBillingDate: '2026-06-01', endOfMonth: 'true' } },
      { name: 'create endOfMonth number', path: '/api/subscriptions', method: 'POST', body: { name: 'x', nextBillingDate: '2026-06-01', endOfMonth: 1 } },
      { name: 'create recordInitialPayment string', path: '/api/subscriptions', method: 'POST', body: { name: 'x', nextBillingDate: '2026-06-01', recordInitialPayment: 'true' } },
      { name: 'create config non-object', path: '/api/channels/telegram', method: 'PUT', body: { enabled: true, config: 'nope' } },
      { name: 'create clearSecrets non-array', path: '/api/channels/telegram', method: 'PUT', body: { enabled: true, clearSecrets: 'botToken' } },
    ];
    for (const tc of badCases) {
      const res = await jsonRequest<{ code?: string }>(env, tc.path, {
        method: tc.method,
        cookie,
        body: tc.body,
      });
      expect(res.status, tc.name).toBe(400);
      expect(res.body.code, tc.name).toBe('VALIDATION_ERROR');
    }

    const created = await jsonRequest<{ subscription: { id: string; endOfMonth: boolean } }>(
      env,
      '/api/subscriptions',
      {
        method: 'POST',
        cookie,
        body: {
          name: 'Strict Bool Sub',
          nextBillingDate: '2026-06-01',
          endOfMonth: true,
          recordInitialPayment: true,
          reminderOffsetsDays: [],
        },
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.subscription.endOfMonth).toBe(true);
    const subId = created.body.subscription.id;
    expect(await listAllPayments(db)).toHaveLength(1);

    const patchBad = await jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}`, {
      method: 'PATCH',
      cookie,
      body: { endOfMonth: 1 },
    });
    expect(patchBad.status).toBe(400);
    expect(patchBad.body.code).toBe('VALIDATION_ERROR');

    const patchGood = await jsonRequest<{ subscription: { endOfMonth: boolean } }>(
      env,
      `/api/subscriptions/${subId}`,
      { method: 'PATCH', cookie, body: { endOfMonth: false } },
    );
    expect(patchGood.status).toBe(200);
    expect(patchGood.body.subscription.endOfMonth).toBe(false);

    // enabled:false is a valid boolean and disables the channel.
    const disable = await jsonRequest<{ channel: { enabled: boolean } }>(
      env,
      '/api/channels/telegram',
      { method: 'PUT', cookie, body: { enabled: false, config: { chatId: '1' } } },
    );
    expect(disable.status).toBe(200);
    expect(disable.body.channel.enabled).toBe(false);
  });

  it('/api/notify channelIds: empty array sends to none, invalid types 400, valid subset filters, undefined sends to all', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    await jsonRequest(env, '/api/channels/telegram', {
      method: 'PUT',
      cookie,
      body: { enabled: true, config: { chatId: '100', botToken: '12345:telegram-token-abc' } },
    });
    await jsonRequest(env, '/api/channels/notifyx', {
      method: 'PUT',
      cookie,
      body: { enabled: true, config: { apiKey: 'notifyx-key-123' } },
    });
    const tokenRes = await jsonRequest<{ token: string }>(env, '/api/settings/third-party-token', {
      method: 'POST',
      cookie,
    });
    const token = tokenRes.body.token;

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));
    const notify = (body: AnyRecord) =>
      jsonRequest<AnyRecord>(env, '/api/notify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body,
      });

    // Empty array => explicitly no channels.
    const none = await notify({ message: 'hello', channelIds: [] });
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({ ok: false, sentCount: 0, failedCount: 0, results: [] });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Invalid channelIds types/values are rejected.
    for (const channelIds of ['telegram', ['bogus'], [123], {}, null, 42]) {
      const res = await notify({ message: 'hello', channelIds });
      expect(res.status, `channelIds=${JSON.stringify(channelIds)}`).toBe(400);
      expect(res.body.code, `channelIds=${JSON.stringify(channelIds)}`).toBe('VALIDATION_ERROR');
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // Valid subset only delivers to those channels.
    const subset = await notify({ message: 'hello', channelIds: ['telegram'] });
    expect(subset.status).toBe(200);
    expect(subset.body).toMatchObject({ ok: true, sentCount: 1, failedCount: 0 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('api.telegram.org');

    // Omitted channelIds delivers to all enabled channels.
    fetchSpy.mockClear();
    const all = await notify({ message: 'hello' });
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ ok: true, sentCount: 2, failedCount: 0 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('aligns password minimum (8) and subscription field limits: name<=120, category<=60, notes<=2000', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };

    // Setup: 7-char password rejected, 8-char accepted.
    const shortSetup = await jsonRequest<{ code?: string }>(env, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'admin', password: '1234567' },
    });
    expect(shortSetup.status).toBe(400);
    expect(shortSetup.body.code).toBe('VALIDATION_ERROR');

    const okSetup = await jsonRequest<{ ok: boolean }>(env, '/api/auth/setup', {
      method: 'POST',
      body: { username: 'admin', password: '12345678' },
    });
    expect(okSetup.status).toBe(201);
    const cookie = extractCookiePair(okSetup.headers.get('set-cookie'));

    const invalidCreate: Array<{ name: string; body: AnyRecord }> = [
      { name: 'name too long', body: { name: 'n'.repeat(121), nextBillingDate: '2026-06-01' } },
      { name: 'name non-string', body: { name: 123, nextBillingDate: '2026-06-01' } },
      { name: 'category too long', body: { name: 'ok', category: 'c'.repeat(61), nextBillingDate: '2026-06-01' } },
      { name: 'category non-string', body: { name: 'ok', category: {}, nextBillingDate: '2026-06-01' } },
      { name: 'notes too long', body: { name: 'ok', notes: 'n'.repeat(2001), nextBillingDate: '2026-06-01' } },
      { name: 'notes non-string', body: { name: 'ok', notes: 5, nextBillingDate: '2026-06-01' } },
    ];
    for (const tc of invalidCreate) {
      const res = await jsonRequest<{ code?: string }>(env, '/api/subscriptions', {
        method: 'POST',
        cookie,
        body: tc.body,
      });
      expect(res.status, tc.name).toBe(400);
      expect(res.body.code, tc.name).toBe('VALIDATION_ERROR');
    }

    // Boundary values are accepted (rejected fields are not silently truncated).
    const boundary = await jsonRequest<{
      subscription: { id: string; name: string; category: string; notes: string };
    }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: {
        name: 'n'.repeat(120),
        category: 'c'.repeat(60),
        notes: 'z'.repeat(2000),
        nextBillingDate: '2026-06-01',
      },
    });
    expect(boundary.status).toBe(201);
    expect(boundary.body.subscription.name).toHaveLength(120);
    expect(boundary.body.subscription.category).toHaveLength(60);
    expect(boundary.body.subscription.notes).toHaveLength(2000);
    const subId = boundary.body.subscription.id;

    const invalidPatch: Array<{ name: string; body: AnyRecord }> = [
      { name: 'name too long', body: { name: 'n'.repeat(121) } },
      { name: 'category too long', body: { category: 'c'.repeat(61) } },
      { name: 'category non-string', body: { category: 5 } },
      { name: 'notes too long', body: { notes: 'z'.repeat(2001) } },
      { name: 'notes non-string', body: { notes: [] } },
    ];
    for (const tc of invalidPatch) {
      const res = await jsonRequest<{ code?: string }>(env, `/api/subscriptions/${subId}`, {
        method: 'PATCH',
        cookie,
        body: tc.body,
      });
      expect(res.status, `patch ${tc.name}`).toBe(400);
      expect(res.body.code, `patch ${tc.name}`).toBe('VALIDATION_ERROR');
    }

    // Existing boundary values can be patched without truncation.
    const patchBoundary = await jsonRequest<{ subscription: { name: string; category: string; notes: string } }>(
      env,
      `/api/subscriptions/${subId}`,
      {
        method: 'PATCH',
        cookie,
        body: { name: 'n'.repeat(120), category: 'c'.repeat(60), notes: 'z'.repeat(2000) },
      },
    );
    expect(patchBoundary.status).toBe(200);
    expect(patchBoundary.body.subscription.name).toHaveLength(120);
    expect(patchBoundary.body.subscription.category).toHaveLength(60);
    expect(patchBoundary.body.subscription.notes).toHaveLength(2000);

    // Settings password change: 7 chars rejected (cookie still valid), 8 chars accepted.
    const shortNewPw = await jsonRequest<{ code?: string }>(env, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { currentPassword: '12345678', newPassword: '1234567' },
    });
    expect(shortNewPw.status).toBe(400);
    expect(shortNewPw.body.code).toBe('VALIDATION_ERROR');
    expect((await jsonRequest(env, '/api/settings', { cookie })).status).toBe(200);

    const okNewPw = await jsonRequest<{ passwordChanged: boolean }>(env, '/api/settings', {
      method: 'PATCH',
      cookie,
      body: { currentPassword: '12345678', newPassword: 'abcdefgh' },
    });
    expect(okNewPw.status).toBe(200);
    expect(okNewPw.body.passwordChanged).toBe(true);
    const newCookie = extractCookiePair(okNewPw.headers.get('set-cookie'));
    expect(newCookie).toBeTruthy();
    expect((await jsonRequest(env, '/api/settings', { cookie: newCookie })).status).toBe(200);
  });

  it('sets no-store/nosniff/referrer-policy security headers on API responses (success, 401, 404, error) and nosniff/referrer on assets', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };

    const health = await jsonRequest(env, '/api/health');
    expect(health.status).toBe(200);
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('referrer-policy')).toBe('no-referrer');

    const unauth = await jsonRequest(env, '/api/settings');
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('cache-control')).toBe('no-store');
    expect(unauth.headers.get('x-content-type-options')).toBe('nosniff');
    expect(unauth.headers.get('referrer-policy')).toBe('no-referrer');

    const notFound = await jsonRequest(env, '/api/nope');
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get('cache-control')).toBe('no-store');
    expect(notFound.headers.get('x-content-type-options')).toBe('nosniff');

    const assetsFetch = vi.fn(async () => new Response('<html>SPA</html>', { status: 200 }));
    const assetRes = await app.request(
      'http://localhost/settings',
      {},
      { DB: db, ASSETS: { fetch: assetsFetch } as unknown as Fetcher },
    );
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(assetRes.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('derives Secure cookies from the request URL and ignores X-Forwarded-Proto', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };

    // http:// URL with spoofed X-Forwarded-Proto: https must NOT set Secure.
    const setupRes = await jsonRequest(env, '/api/auth/setup', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.30', 'X-Forwarded-Proto': 'https' },
      body: { username: 'admin', password: 'password123' },
    });
    expect(setupRes.status).toBe(201);
    expect(setupRes.headers.get('set-cookie')).not.toContain('Secure');

    // https:// request URL sets Secure even when X-Forwarded-Proto says http.
    const httpsLogin = await app.request(
      'https://subs.example.com/api/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.30',
          'X-Forwarded-Proto': 'http',
        },
        body: JSON.stringify({ username: 'admin', password: 'password123' }),
      },
      env,
    );
    expect(httpsLogin.status).toBe(200);
    expect(httpsLogin.headers.get('set-cookie')).toContain('Secure');

    const logout = await jsonRequest(env, '/api/auth/logout', {
      method: 'POST',
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    expect(logout.status).toBe(200);
    expect(logout.headers.get('set-cookie')).not.toContain('Secure');
  });

  it('CSRF hardening: cross-origin unsafe requests blocked, non-JSON content types rejected, same-origin JSON allowed', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);

    const crossOrigin = await jsonRequest<{ code?: string }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      headers: { Origin: 'https://evil.example' },
      body: { name: 'CSRF', nextBillingDate: '2026-06-01' },
    });
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.body.code).toBe('CSRF_BLOCKED');
    expect(crossOrigin.headers.get('cache-control')).toBe('no-store');

    const nullOrigin = await jsonRequest<{ code?: string }>(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      headers: { Origin: 'null' },
      body: { name: 'CSRF2', nextBillingDate: '2026-06-01' },
    });
    expect(nullOrigin.status).toBe(403);
    expect(nullOrigin.body.code).toBe('CSRF_BLOCKED');

    // Same-origin JSON allowed.
    const sameOrigin = await jsonRequest(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      headers: { Origin: 'http://localhost' },
      body: { name: 'Same Origin', nextBillingDate: '2026-06-01' },
    });
    expect(sameOrigin.status).toBe(201);

    // Form / text content types blocked even from same origin (classic CSRF vectors).
    for (const contentType of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data']) {
      const res = await jsonRequest<{ code?: string }>(env, '/api/subscriptions', {
        method: 'POST',
        cookie,
        headers: { 'Content-Type': contentType, Origin: 'http://localhost' },
        rawBody: 'name=evil&nextBillingDate=2026-06-01',
      });
      expect(res.status, contentType).toBe(415);
      expect(res.body.code, contentType).toBe('UNSUPPORTED_MEDIA_TYPE');
    }

    // JSON with charset parameter is accepted.
    const charset = await jsonRequest(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: 'http://localhost' },
      rawBody: JSON.stringify({ name: 'Charset OK', nextBillingDate: '2026-06-01' }),
    });
    expect(charset.status).toBe(201);

    // Safe methods are not affected by content-type/origin checks.
    const getWithText = await jsonRequest(env, '/api/health', {
      headers: { 'Content-Type': 'text/plain', Origin: 'https://other.example' },
    });
    expect(getWithText.status).toBe(200);

    // Body-less unsafe request without Content-Type still allowed (e.g. logout/acknowledge style calls).
    const bodyless = await jsonRequest(env, '/api/auth/logout', { method: 'POST', cookie });
    expect(bodyless.status).toBe(200);
  });

  it('rate limits login and third-party notify per client IP with generous thresholds and Retry-After', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };

    // Login: 60 attempts from one IP allowed, 61st -> 429.
    const loginIp = '203.0.113.77';
    let lastLogin: Awaited<ReturnType<typeof jsonRequest>> | null = null;
    for (let i = 0; i < 61; i++) {
      const res = await jsonRequest<{ code?: string }>(env, '/api/auth/login', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': loginIp },
        body: { username: 'admin', password: 'wrong' },
      });
      lastLogin = res;
      if (i < 60) {
        expect(res.status, `login attempt ${i + 1}`).toBe(409); // setup not complete
      }
    }
    expect(lastLogin?.status).toBe(429);
    expect((lastLogin?.body as { code?: string }).code).toBe('RATE_LIMITED');
    expect(Number(lastLogin?.headers.get('retry-after'))).toBeGreaterThan(0);

    // A different client IP is unaffected.
    const otherIp = await jsonRequest(env, '/api/auth/login', {
      method: 'POST',
      headers: { 'X-Forwarded-For': '203.0.113.78, 10.0.0.1' },
      body: { username: 'admin', password: 'wrong' },
    });
    expect(otherIp.status).toBe(409);

    // Notify: 120 attempts from one IP allowed, 121st -> 429.
    const notifyIp = '203.0.113.79';
    for (let i = 0; i < 120; i++) {
      const res = await jsonRequest(env, '/api/notify', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': notifyIp },
        body: { message: 'hi' },
      });
      expect(res.status, `notify attempt ${i + 1}`).toBe(401);
    }
    const limited = await jsonRequest<{ code?: string }>(env, '/api/notify', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': notifyIp },
      body: { message: 'hi' },
    });
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('hardening: security headers/CSP for SPA assets and API, plus oversized-body 413 guard', async () => {
    const db = new MockD1Database();
    const assetFetch = async () =>
      new Response('<!doctype html><html><body>ok</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    const env = { DB: db, ASSETS: { fetch: assetFetch } } as unknown as Bindings;

    const httpsHtml = await app.request('https://subs.example/', {}, env);
    expect(httpsHtml.status).toBe(200);
    expect(httpsHtml.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(httpsHtml.headers.get('content-security-policy')).not.toContain("'unsafe-eval'");
    expect(httpsHtml.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(httpsHtml.headers.get('x-frame-options')).toBe('DENY');
    expect(httpsHtml.headers.get('x-content-type-options')).toBe('nosniff');
    expect(httpsHtml.headers.get('referrer-policy')).toBe('no-referrer');
    expect(httpsHtml.headers.get('permissions-policy')).toContain('camera=()');
    expect(httpsHtml.headers.get('strict-transport-security')).toContain('max-age=31536000');
    expect(httpsHtml.headers.get('cross-origin-resource-policy')).toBe('same-origin');

    // Plain HTTP (local dev) must not send HSTS.
    const httpHtml = await app.request('http://localhost:8787/', {}, env);
    expect(httpHtml.headers.get('strict-transport-security')).toBeNull();
    expect(httpHtml.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);

    // API responses carry hardening headers, never CSP-bypassing scripts, and no-store.
    const health = await app.request('http://localhost/api/health', {}, env);
    expect(health.status).toBe(200);
    expect(health.headers.get('x-frame-options')).toBe('DENY');
    expect(health.headers.get('cache-control')).toBe('no-store');

    // Declared oversized JSON body is rejected with 413 before any parsing.
    const oversized = await app.request(
      'http://localhost/api/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(MAX_JSON_BODY_BYTES + 1),
        },
        body: '{}',
      },
      env,
    );
    expect(oversized.status).toBe(413);
    expect((await oversized.json()) as { code?: string }).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  });

  it('hardening: setup is throttled pre-setup and rejects already-initialized workspaces before hashing', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };

    // 20 setup attempts per IP / 5 min; invalid bodies still count toward the throttle.
    for (let i = 0; i < 20; i++) {
      const res = await jsonRequest(env, '/api/auth/setup', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.90' },
        body: { username: '', password: '' },
      });
      expect(res.status, `setup attempt ${i + 1}`).toBe(400);
    }
    const limited = await jsonRequest<{ code?: string }>(env, '/api/auth/setup', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.90' },
      body: { username: 'admin', password: 'password123' },
    });
    expect(limited.status).toBe(429);
    expect(limited.body.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);

    // A different IP can still initialize; after that, setup returns 409 immediately.
    const ok = await jsonRequest<{ ok: boolean }>(env, '/api/auth/setup', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.91' },
      body: { username: 'owner', password: 'password123' },
    });
    expect(ok.status).toBe(201);
    const again = await jsonRequest<{ code?: string }>(env, '/api/auth/setup', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.92' },
      body: { username: 'other', password: 'password123' },
    });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('ALREADY_SETUP');
  });

  it('hardening: /api/notify caps title, message and channelIds lengths', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);
    const tokenRes = await jsonRequest<{ token: string }>(env, '/api/settings/third-party-token', {
      method: 'POST',
      cookie,
    });
    const token = tokenRes.body.token;
    const notify = (body: AnyRecord) =>
      jsonRequest<AnyRecord>(env, '/api/notify', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body,
      });

    const longMessage = await notify({ message: 'm'.repeat(4001) });
    expect(longMessage.status).toBe(400);
    expect(longMessage.body.code).toBe('VALIDATION_ERROR');

    const longTitle = await notify({ title: 't'.repeat(201), message: 'ok' });
    expect(longTitle.status).toBe(400);
    expect(longTitle.body.code).toBe('VALIDATION_ERROR');

    const manyChannels = await notify({
      message: 'ok',
      channelIds: Array.from({ length: 33 }, () => 'telegram'),
    });
    expect(manyChannels.status).toBe(400);
    expect(manyChannels.body.code).toBe('VALIDATION_ERROR');
  });

  it('hardening: restore rejects unsafe IDs and duplicate channels, hides internal D1 errors, enforces bootstrap policy', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);
    await jsonRequest(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: 'Restore Target', nextBillingDate: '2026-06-01' },
    });
    const exportRes = await jsonRequest<AnyRecord>(env, '/api/backup', { cookie });
    expect(exportRes.status).toBe(200);
    const base = exportRes.body as AnyRecord;

    // P1: restore must not accept ids that can break out of HTML attributes/templates.
    const badId = structuredClone(base);
    (badId.subscriptions as AnyRecord[])[0].id = 'x"><img src=x onerror="window.__xss=1">';
    const badIdRes = await jsonRequest<{ code?: string; error?: string }>(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { mode: 'merge', backup: badId },
    });
    expect(badIdRes.status).toBe(400);
    expect(badIdRes.body.code).toBe('RESTORE_ERROR');
    expect(badIdRes.body.error).toMatch(/subscription id may only contain/i);
    expect((await jsonRequest<{ items: unknown[] }>(env, '/api/subscriptions', { cookie })).body.items).toHaveLength(1);

    // Duplicate channel ids are rejected instead of silently last-wins / overcounting.
    const dupChannels = structuredClone(base);
    const channel = {
      id: 'telegram',
      enabled: true,
      config: { botToken: '123:abc', chatId: '100' },
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    dupChannels.channels = [channel, { ...channel, enabled: false }];
    const dupRes = await jsonRequest<{ error?: string }>(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { mode: 'merge', backup: dupChannels },
    });
    expect(dupRes.status).toBe(400);
    expect(dupRes.body.error).toMatch(/duplicate notification channel/i);

    // Unexpected D1/internal failures must be a generic 500, never a 400 echoing SQL/schema detail.
    const origBatch = db.batch.bind(db);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    db.batch = (async () => {
      throw new Error('D1_ERROR: UNIQUE constraint failed: payment_records.id: SQLITE_CONSTRAINT (internal detail)');
    }) as MockD1Database['batch'];
    const internal = await jsonRequest<{ code?: string; error?: string }>(env, '/api/restore', {
      method: 'POST',
      cookie,
      body: { mode: 'merge', backup: base },
    });
    db.batch = origBatch;
    expect(internal.status).toBe(500);
    expect(internal.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(internal.body)).not.toMatch(/D1_ERROR|SQLITE|payment_records|constraint/i);
    errorSpy.mockRestore();

    // Bootstrap env must obey the same 8–256 / ≤64 policy as the setup form.
    const weakDb = new MockD1Database();
    const weakEnv = { DB: weakDb, BOOTSTRAP_ADMIN_PASSWORD: 'short' } as unknown as Bindings;
    const weakSession = await jsonRequest<{ setupRequired?: boolean }>(weakEnv, '/api/auth/session');
    expect(weakSession.body.setupRequired).toBe(true);
    const weakLogin = await jsonRequest(weakEnv, '/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'short' },
    });
    expect(weakLogin.status).toBe(409);

    const longUserDb = new MockD1Database();
    const longUserEnv = {
      DB: longUserDb,
      BOOTSTRAP_ADMIN_PASSWORD: 'longenough1',
      BOOTSTRAP_ADMIN_USERNAME: 'u'.repeat(65),
    } as unknown as Bindings;
    const longUserSession = await jsonRequest<{ setupRequired?: boolean }>(longUserEnv, '/api/auth/session');
    expect(longUserSession.body.setupRequired).toBe(true);

    const goodDb = new MockD1Database();
    const goodEnv = {
      DB: goodDb,
      BOOTSTRAP_ADMIN_PASSWORD: 'longenough1',
      BOOTSTRAP_ADMIN_USERNAME: 'owner',
    } as unknown as Bindings;
    const goodSession = await jsonRequest<{ setupRequired?: boolean; authenticated?: boolean }>(
      goodEnv,
      '/api/auth/session',
    );
    expect(goodSession.body.setupRequired).toBe(false);
    expect(goodSession.body.authenticated).toBe(false);
    const goodLogin = await jsonRequest(goodEnv, '/api/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'longenough1' },
    });
    expect(goodLogin.status).toBe(200);
  });

  it('hardening: long search queries are UTF-8 truncated for D1 LIKE, log pagination is validated, oversized chunked bodies are 413', async () => {
    const db = new MockD1Database();
    const env: Bindings = { DB: db };
    const { cookie } = await setupAdmin(env);
    const longName = 'a'.repeat(48);
    await jsonRequest(env, '/api/subscriptions', {
      method: 'POST',
      cookie,
      body: { name: longName, nextBillingDate: '2026-06-01' },
    });
    // 60-byte query > D1's 48-byte LIKE budget is truncated to 48 bytes and still matches.
    const search = await jsonRequest<{ items: Array<{ name: string }> }>(
      env,
      `/api/subscriptions?q=${'a'.repeat(60)}`,
      { cookie },
    );
    expect(search.status).toBe(200);
    expect(search.body.items).toHaveLength(1);

    // Log pagination: non-integer/out-of-range limits and oversized cursors are 400.
    for (const qs of ['limit=1.5', 'limit=0', 'limit=101', `before=${'x'.repeat(513)}`]) {
      const res = await jsonRequest(env, `/api/logs/deliveries?${qs}`, { cookie });
      expect(res.status, qs).toBe(400);
    }
    const okLogs = await jsonRequest(env, '/api/logs/deliveries?limit=100', { cookie });
    expect(okLogs.status).toBe(200);

    // Byte-accurate body budget: 11 MB ASCII body without Content-Length → 413.
    const asciiBig = '{"x":"' + 'a'.repeat(11 * 1024 * 1024) + '"}';
    const asciiRes = await app.request(
      'http://localhost/api/auth/login',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: asciiBig },
      env,
    );
    expect(asciiRes.status).toBe(413);

    // 4M CJK chars = 12 MB UTF-8 but only 4M UTF-16 code units: must still be rejected (413).
    const cjkBig = '{"x":"' + '界'.repeat(4_000_000) + '"}';
    const cjkRes = await app.request(
      'http://localhost/api/auth/login',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: cjkBig },
      env,
    );
    expect(cjkRes.status).toBe(413);
  });
});
