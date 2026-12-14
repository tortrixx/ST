import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../../src/worker/app';
import type { Bindings } from '../../src/worker/env';
import { resetTestDnsResolver, usePublicTestDnsResolver } from './dns-fixture';
import { MockD1Database } from './mock-d1';

function makeEnv(db: MockD1Database, extra: Partial<Bindings> = {}): Bindings {
  return {
    DB: db,
    ...extra,
  };
}

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0].trim();
}

describe('Worker API: Auth, Subscriptions, Dashboard, Channels, Backup', () => {
  let db: MockD1Database;

  beforeEach(() => {
    usePublicTestDnsResolver();
    db = new MockD1Database();
  });

  afterEach(() => {
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  it('delegates non-/api requests to ASSETS fetcher', async () => {
    const assetsFetch = vi.fn(async () => new Response('<html>SPA</html>', { status: 200 }));
    const env = makeEnv(db, { ASSETS: { fetch: assetsFetch } as unknown as Fetcher });

    const res = await app.request('http://localhost/settings', { method: 'GET' }, env);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<html>SPA</html>');
    expect(assetsFetch).toHaveBeenCalledTimes(1);
  });

  it('supports atomic setup, concurrent 409 conflict, login, and password/jwt_secret rotation', async () => {
    const env = makeEnv(db);

    const s1 = await app.request('http://localhost/api/auth/session', {}, env);
    expect(s1.status).toBe(200);
    expect(await s1.json()).toEqual({ authenticated: false, setupRequired: true });

    // Concurrent setup calls: only one should succeed (201), the other must get 409
    const [r1, r2] = await Promise.all([
      app.request(
        'http://localhost/api/auth/setup',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'alice', password: 'password123' }),
        },
        env,
      ),
      app.request(
        'http://localhost/api/auth/setup',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'bob', password: 'password456' }),
        },
        env,
      ),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const winnerRes = r1.status === 201 ? r1 : r2;
    const winnerBody = (await winnerRes.json()) as { username: string };
    const oldCookie = extractCookiePair(winnerRes.headers.get('set-cookie'));
    expect(oldCookie).toContain('substracker_session=');

    // Login with HTTPS sets Secure cookie
    const loginRes = await app.request(
      'https://subs.example.com/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: winnerBody.username,
          password: winnerBody.username === 'alice' ? 'password123' : 'password456',
        }),
      },
      env,
    );
    expect(loginRes.status).toBe(200);
    const loginSetCookie = loginRes.headers.get('set-cookie') ?? '';
    expect(loginSetCookie).toContain('HttpOnly');
    expect(loginSetCookie).toContain('SameSite=Lax');
    expect(loginSetCookie).toContain('Secure');

    // Change password via PATCH /api/settings -> rotates jwt_secret and refreshes cookie
    const oldPass = winnerBody.username === 'alice' ? 'password123' : 'password456';
    const patchRes = await app.request(
      'http://localhost/api/settings',
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Cookie: oldCookie,
        },
        body: JSON.stringify({
          currentPassword: oldPass,
          newPassword: 'newpassword789',
        }),
      },
      env,
    );
    expect(patchRes.status).toBe(200);
    const newCookie = extractCookiePair(patchRes.headers.get('set-cookie'));
    expect(newCookie).toBeTruthy();
    expect(newCookie).not.toBe(oldCookie);

    // Old JWT cookie must now be rejected (401)
    const oldAccess = await app.request(
      'http://localhost/api/settings',
      { headers: { Cookie: oldCookie } },
      env,
    );
    expect(oldAccess.status).toBe(401);

    // New JWT cookie works
    const newAccess = await app.request(
      'http://localhost/api/settings',
      { headers: { Cookie: newCookie } },
      env,
    );
    expect(newAccess.status).toBe(200);
  });

  it('bootstraps admin from BOOTSTRAP_ADMIN_PASSWORD only before setup completes', async () => {
    const env = makeEnv(db, {
      BOOTSTRAP_ADMIN_PASSWORD: 'boot-secret-password',
      BOOTSTRAP_ADMIN_USERNAME: 'rootadmin',
    });

    const sessionRes = await app.request('http://localhost/api/auth/session', {}, env);
    expect(await sessionRes.json()).toEqual({ authenticated: false, setupRequired: false });

    const loginRes = await app.request(
      'http://localhost/api/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'rootadmin', password: 'boot-secret-password' }),
      },
      env,
    );
    expect(loginRes.status).toBe(200);

    // Trying POST /api/auth/setup afterwards must fail with 409
    const setupRes = await app.request(
      'http://localhost/api/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'attacker', password: 'hacked123' }),
      },
      env,
    );
    expect(setupRes.status).toBe(409);
  });

  it('handles subscription CRUD, renew status guard, payment delete without rollback, and dashboard', async () => {
    const env = makeEnv(db);
    const setupRes = await app.request(
      'http://localhost/api/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'password123', timezone: 'Asia/Shanghai' }),
      },
      env,
    );
    const cookie = extractCookiePair(setupRes.headers.get('set-cookie'));

    // Mock Frankfurter rates fetch
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ base: 'CNY', rates: { USD: 0.14, EUR: 0.13 } }), { status: 200 }),
    );

    const createRes = await app.request(
      'http://localhost/api/subscriptions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          name: 'Cloudflare Pro',
          category: 'Cloud',
          status: 'active',
          renewalPolicy: 'manual_renew',
          calendarType: 'solar',
          intervalValue: 1,
          intervalUnit: 'month',
          nextBillingDate: '2026-12-20',
          amount: 20,
          currency: 'USD',
          reminderOffsetsDays: [7, 3, 0],
          recordInitialPayment: true,
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { subscription: { id: string; nextBillingDate: string } };
    const subId = created.subscription.id;

    // Renew active subscription
    const renewRes = await app.request(
      `http://localhost/api/subscriptions/${subId}/renew`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ paidAt: '2026-12-14', note: 'Paid via card' }),
      },
      env,
    );
    expect(renewRes.status).toBe(200);
    const renewed = (await renewRes.json()) as {
      subscription: { nextBillingDate: string };
      payment: { id: string; periodStart: string; periodEnd: string };
    };
    expect(renewed.subscription.nextBillingDate).toBe('2027-01-20');
    expect(renewed.payment.periodStart).toBe('2026-12-20');
    expect(renewed.payment.periodEnd).toBe('2027-01-20');

    // Delete payment does NOT roll back nextBillingDate
    const delPayRes = await app.request(
      `http://localhost/api/subscriptions/${subId}/payments/${renewed.payment.id}`,
      { method: 'DELETE', headers: { Cookie: cookie } },
      env,
    );
    expect(delPayRes.status).toBe(200);

    const getRes = await app.request(
      `http://localhost/api/subscriptions/${subId}`,
      { headers: { Cookie: cookie } },
      env,
    );
    const detail = (await getRes.json()) as { subscription: { nextBillingDate: string }; payments: unknown[] };
    expect(detail.subscription.nextBillingDate).toBe('2027-01-20');
    expect(detail.payments).toHaveLength(1); // Only initial payment remains

    // Pause subscription -> renew must fail with 409 Conflict
    await app.request(
      `http://localhost/api/subscriptions/${subId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ status: 'paused' }),
      },
      env,
    );
    const pausedRenewRes = await app.request(
      `http://localhost/api/subscriptions/${subId}/renew`,
      { method: 'POST', headers: { Cookie: cookie } },
      env,
    );
    expect(pausedRenewRes.status).toBe(409);

    // Resume and check dashboard
    await app.request(
      `http://localhost/api/subscriptions/${subId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ status: 'active' }),
      },
      env,
    );
    const dashRes = await app.request(
      'http://localhost/api/dashboard',
      { headers: { Cookie: cookie } },
      env,
    );
    expect(dashRes.status).toBe(200);
    const dash = (await dashRes.json()) as {
      mrrNormalized: number;
      arrNormalized: number;
      exchangeRates: { source: string };
      categoryBreakdown: Array<{ category: string }>;
    };
    expect(dash.exchangeRates.source).toBe('live');
    expect(dash.mrrNormalized).toBeCloseTo(20 / 0.14, 2);
    expect(dash.arrNormalized).toBeCloseTo((20 / 0.14) * 12, 2);
    expect(dash.categoryBreakdown[0].category).toBe('Cloud');
  });

  it('enforces SSRF protection, channel secret masking/preservation, redaction, third-party Bearer auth, and safe backup/restore', async () => {
    const env = makeEnv(db);
    const setupRes = await app.request(
      'http://localhost/api/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'password123' }),
      },
      env,
    );
    const cookie = extractCookiePair(setupRes.headers.get('set-cookie'));

    // SSRF rejection on localhost, private IPv4, link-local metadata, IPv6 ::1, .local
    const blockedUrls = [
      'http://localhost:8080/hook',
      'http://127.0.0.1/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://192.168.1.10/hook',
      'http://[::1]:3000/hook',
      'https://nas.local/hook',
      'ftp://example.com/hook',
    ];
    for (const url of blockedUrls) {
      const ssrfRes = await app.request(
        'http://localhost/api/channels/webhook',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ enabled: true, config: { url, method: 'POST' } }),
        },
        env,
      );
      expect(ssrfRes.status).toBe(400);
    }

    // Save Telegram channel secret and verify masking & preservation
    const saveTg = await app.request(
      'http://localhost/api/channels/telegram',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          enabled: true,
          config: { chatId: '123456', botToken: '99999:SUPER_SECRET_BOT_TOKEN' },
        }),
      },
      env,
    );
    expect(saveTg.status).toBe(200);
    const savedTgBody = (await saveTg.json()) as {
      channel: { config: Record<string, unknown>; hasSecret: Record<string, boolean> };
    };
    expect(savedTgBody.channel.config.botToken).toBe('********');
    expect(savedTgBody.channel.hasSecret.botToken).toBe(true);

    // Update chatId while sending '********' -> preserves existing botToken
    await app.request(
      'http://localhost/api/channels/telegram',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          enabled: true,
          config: { chatId: '654321', botToken: '********' },
        }),
      },
      env,
    );

    // Test channel failure redacts botToken from error/responseExcerpt
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Bad request for token 99999:SUPER_SECRET_BOT_TOKEN', { status: 400 }),
    );
    const testChRes = await app.request(
      'http://localhost/api/channels/telegram/test',
      { method: 'POST', headers: { Cookie: cookie } },
      env,
    );
    const testChBody = (await testChRes.json()) as { ok: boolean; responseExcerpt?: string; error?: string };
    expect(testChBody.ok).toBe(false);
    expect(testChBody.responseExcerpt).not.toContain('SUPER_SECRET_BOT_TOKEN');
    expect(testChBody.responseExcerpt).toContain('[REDACTED]');

    // Generate third-party token and test /api/notify Bearer-only
    const tokenRes = await app.request(
      'http://localhost/api/settings/third-party-token',
      { method: 'POST', headers: { Cookie: cookie } },
      env,
    );
    const { token } = (await tokenRes.json()) as { token: string };
    expect(token.startsWith('st_')).toBe(true);

    // Query token must be rejected
    const queryReject = await app.request(
      `http://localhost/api/notify?token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'hi' }),
      },
      env,
    );
    expect(queryReject.status).toBe(401);

    // Bearer token succeeds
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const notifyRes = await app.request(
      'http://localhost/api/notify',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ title: 'Alert', message: 'Server disk 90%' }),
      },
      env,
    );
    expect(notifyRes.status).toBe(200);
    expect(await notifyRes.json()).toMatchObject({ ok: true, sentCount: 1, failedCount: 0 });

    // Backup never leaks auth secrets or channel secrets by default
    const backupRes = await app.request(
      'http://localhost/api/backup',
      { headers: { Cookie: cookie } },
      env,
    );
    const backupText = await backupRes.text();
    expect(backupText).not.toContain('SUPER_SECRET_BOT_TOKEN');
    expect(backupText).not.toContain('pbkdf2_sha256');
    expect(backupText).not.toContain('jwt_secret');
    expect(backupText).not.toContain('third_party_token_hash');

    const backupJson = JSON.parse(backupText) as Record<string, unknown>;
    const emptyReplace = await app.request(
      'http://localhost/api/restore',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ backup: backupJson, mode: 'replace' }),
      },
      env,
    );
    expect(emptyReplace.status).toBe(400);

    const allowEmptyReplace = await app.request(
      'http://localhost/api/restore',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ backup: backupJson, mode: 'replace', allowEmpty: true }),
      },
      env,
    );
    expect(allowEmptyReplace.status).toBe(200);
  });

  it('lists and dispatches all 11 notification channels, supports clearSecrets and log pagination', async () => {
    const env = makeEnv(db);
    const setupRes = await app.request(
      'http://localhost/api/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'password123' }),
      },
      env,
    );
    const cookie = extractCookiePair(setupRes.headers.get('set-cookie'));

    const listRes = await app.request('http://localhost/api/channels', { headers: { Cookie: cookie } }, env);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<{ id: string }> };
    expect(listBody.items.map((c) => c.id)).toEqual([
      'telegram',
      'bark',
      'notifyx',
      'webhook',
      'wecom',
      'resend',
      'gotify',
      'serverchan',
      'pushplus',
      'ntfy',
      'wpush',
    ]);

    const channelConfigs: Array<{ id: string; config: Record<string, unknown> }> = [
      { id: 'telegram', config: { chatId: '100', botToken: '12345:tg-secret' } },
      { id: 'bark', config: { serverUrl: 'https://api.day.app', deviceKey: 'bark-key-123' } },
      { id: 'notifyx', config: { apiKey: 'notifyx-key-123' } },
      { id: 'webhook', config: { url: 'https://example.com/hook', method: 'POST', headersJson: '{"X-Auth":"hdr-secret"}' } },
      { id: 'wecom', config: { webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-key', msgType: 'markdown' } },
      { id: 'resend', config: { apiKey: 're_secret_123', fromEmail: 'a@example.com', toEmail: 'b@example.com' } },
      { id: 'gotify', config: { serverUrl: 'https://gotify.example.com', appToken: 'gotify-token-123' } },
      { id: 'serverchan', config: { sendKey: 'SCT_secret_123' } },
      { id: 'pushplus', config: { token: 'pp-token-123', channel: 'wechat' } },
      { id: 'ntfy', config: { serverUrl: 'https://ntfy.sh', topic: 'subs-topic', token: 'ntfy-token-123' } },
      { id: 'wpush', config: { apiKey: 'wpush-key-123', channel: 'wechat' } },
    ];

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));

    for (const ch of channelConfigs) {
      const putRes = await app.request(
        `http://localhost/api/channels/${ch.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ enabled: true, config: ch.config }),
        },
        env,
      );
      expect(putRes.status).toBe(200);

      const testRes = await app.request(
        `http://localhost/api/channels/${ch.id}/test`,
        { method: 'POST', headers: { Cookie: cookie } },
        env,
      );
      expect(testRes.status).toBe(200);
      expect(await testRes.json()).toMatchObject({ ok: true, channelId: ch.id });
    }
    expect(fetchSpy).toHaveBeenCalledTimes(11);

    // Clear secret on telegram via clearSecrets
    const clearRes = await app.request(
      'http://localhost/api/channels/telegram',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ enabled: false, config: { chatId: '100' }, clearSecrets: ['botToken'] }),
      },
      env,
    );
    expect(clearRes.status).toBe(200);
    const cleared = (await clearRes.json()) as {
      channel: { hasSecret: Record<string, boolean>; config: Record<string, unknown> };
    };
    expect(cleared.channel.hasSecret.botToken).toBe(false);
    expect(cleared.channel.config.botToken).toBe('');

    // Backup without secrets + merge restore preserves remaining secrets (e.g., notifyx apiKey)
    const backupRes = await app.request('http://localhost/api/backup', { headers: { Cookie: cookie } }, env);
    const backup = await backupRes.json();
    const restoreRes = await app.request(
      'http://localhost/api/restore',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ backup, mode: 'merge' }),
      },
      env,
    );
    expect(restoreRes.status).toBe(200);

    // Check notifyx still sends using preserved secret after merge restore
    const postRestoreTest = await app.request(
      'http://localhost/api/channels/notifyx/test',
      { method: 'POST', headers: { Cookie: cookie } },
      env,
    );
    expect(await postRestoreTest.json()).toMatchObject({ ok: true, channelId: 'notifyx' });

    // Trigger subscription test-notify to generate delivery_logs and verify pagination
    const subRes = await app.request(
      'http://localhost/api/subscriptions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          name: 'Log Test Sub',
          nextBillingDate: '2026-12-30',
        }),
      },
      env,
    );
    const { subscription } = (await subRes.json()) as { subscription: { id: string } };
    await app.request(
      `http://localhost/api/subscriptions/${subscription.id}/test-notify`,
      { method: 'POST', headers: { Cookie: cookie } },
      env,
    );

    const logsPage1 = await app.request(
      'http://localhost/api/logs/deliveries?limit=5',
      { headers: { Cookie: cookie } },
      env,
    );
    const p1 = (await logsPage1.json()) as { items: unknown[]; nextBefore: string | null; hasMore: boolean };
    expect(p1.items).toHaveLength(5);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextBefore).toBeTruthy();
  });
});
