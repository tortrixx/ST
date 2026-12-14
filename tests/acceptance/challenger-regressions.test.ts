import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_CATCHUP_CYCLES_LUNAR,
  MAX_CATCHUP_CYCLES_SOLAR,
  addLunarPeriod,
  advanceBillingDate,
  catchUpAutoAdvance,
  evaluateSubscriptionReminders,
  formatYmd,
  isLeapSolarYear,
  leapDays,
  leapMonth,
  localHourInTimezone,
  lunarToSolar,
  solarToLunar,
  todayYmd,
} from '@/domain';
import { app } from '../../src/worker/app';
import {
  createSubscription,
  listAllPayments,
  upsertChannel,
  upsertSettings,
} from '../../src/worker/db/repositories';
import type { Bindings } from '../../src/worker/env';
import { redactSecrets } from '../../src/worker/notify/channel';
import { validateExternalUrl } from '../../src/worker/notify/ssrf';
import { runScheduler } from '../../src/worker/scheduler';
import { resetTestDnsResolver, usePublicTestDnsResolver } from '../worker/dns-fixture';
import { MockD1Database } from '../worker/mock-d1';

function extractCookiePair(setCookieHeader: string | null): string {
  if (!setCookieHeader) return '';
  return setCookieHeader.split(';')[0].trim();
}

describe('Challenger Regression & Boundary Suite (Shard 1)', () => {
  beforeEach(() => {
    usePublicTestDnsResolver();
  });

  afterEach(() => {
    resetTestDnsResolver();
    vi.restoreAllMocks();
  });

  describe('1. Calendar & Lunar edge cases', () => {
    it('handles solar leap years (2024, 2028, 2100 non-leap), EOM clamping, and endOfMonth recovery', () => {
      expect(isLeapSolarYear(2024)).toBe(true);
      expect(isLeapSolarYear(2028)).toBe(true);
      expect(isLeapSolarYear(2100)).toBe(false);

      const monthlyNoEom = {
        calendarType: 'solar' as const,
        intervalValue: 1,
        intervalUnit: 'month' as const,
        endOfMonth: false,
      };
      const monthlyEom = { ...monthlyNoEom, endOfMonth: true };
      const yearly = {
        calendarType: 'solar' as const,
        intervalValue: 1,
        intervalUnit: 'year' as const,
        endOfMonth: false,
      };

      expect(advanceBillingDate('2025-01-31', monthlyNoEom)).toBe('2025-02-28');
      expect(advanceBillingDate('2024-01-31', monthlyNoEom)).toBe('2024-02-29');
      expect(advanceBillingDate('2024-02-29', yearly)).toBe('2025-02-28');
      expect(advanceBillingDate('2024-02-29', { ...yearly, intervalValue: 4 })).toBe('2028-02-29');
      expect(advanceBillingDate('2096-02-29', { ...yearly, intervalValue: 4 })).toBe('2100-02-28');
      expect(advanceBillingDate('2025-02-28', monthlyEom)).toBe('2025-03-31');
      expect(advanceBillingDate('2100-02-28', monthlyEom)).toBe('2100-03-31');
    });

    it('matches ICU Chinese calendar across leap-month years (2023, 2025) and 30-day leap months', () => {
      const fmt = new Intl.DateTimeFormat('en-u-ca-chinese', {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        timeZone: 'Asia/Shanghai',
      });

      for (const yr of [2023, 2025]) {
        for (let m = 1; m <= 12; m++) {
          const maxD = new Date(Date.UTC(yr, m, 0)).getUTCDate();
          for (let d = 1; d <= maxD; d++) {
            const ymd = formatYmd(yr, m, d);
            const lunar = solarToLunar(ymd);
            expect(lunar).not.toBeNull();
            expect(lunarToSolar(lunar!)).toBe(ymd);

            const dt = new Date(Date.UTC(yr, m - 1, d, 4, 0, 0));
            const parts = Object.fromEntries(fmt.formatToParts(dt).map((p) => [p.type, p.value]));
            expect(lunar!.year).toBe(Number.parseInt(parts.relatedYear ?? parts.year, 10));
            expect(lunar!.month).toBe(Number.parseInt(parts.month, 10));
            expect(lunar!.day).toBe(Number.parseInt(parts.day, 10));
            expect(lunar!.isLeap).toBe(parts.month.endsWith('bis'));
          }
        }
      }

      // 2023 leap 2nd month & 2025 leap 6th month
      expect(leapMonth(2023)).toBe(2);
      expect(leapMonth(2025)).toBe(6);
      const l2023 = solarToLunar('2023-03-22')!;
      expect(l2023).toMatchObject({ year: 2023, month: 2, day: 1, isLeap: true });
      expect(addLunarPeriod(l2023, 1, 'month')).toMatchObject({ year: 2023, month: 3, day: 1, isLeap: false });
      expect(addLunarPeriod(l2023, 1, 'year')).toMatchObject({ year: 2024, month: 2, day: 1, isLeap: false });

      // 30-day leap month day clamping across years
      let thirtyDayYear = 0;
      for (let y = 1900; y <= 2100; y++) {
        if (leapMonth(y) > 0 && leapDays(y) === 30) {
          thirtyDayYear = y;
          break;
        }
      }
      expect(thirtyDayYear).toBeGreaterThan(0);
      const lm = leapMonth(thirtyDayYear);
      const nextYr = addLunarPeriod({ year: thirtyDayYear, month: lm, day: 30, isLeap: true }, 1, 'year');
      expect(nextYr).not.toBeNull();
      expect(lunarToSolar(nextYr!)).not.toBeNull();
    });

    it('enforces exact catchUpAutoAdvance cap boundaries below/at/above MAX_CATCHUP_CYCLES', () => {
      const baseSolar = {
        status: 'active' as const,
        renewalPolicy: 'auto_advance' as const,
        calendarType: 'solar' as const,
        intervalValue: 1,
        intervalUnit: 'day' as const,
        endOfMonth: false,
        nextBillingDate: '2025-01-01',
        amount: 10,
        currency: 'CNY',
        overdueAcknowledgedAt: null,
      };

      const c119 = catchUpAutoAdvance(baseSolar, '2025-04-30');
      expect(c119.advancedCycles).toBe(119);
      expect(c119.hitCatchupCap).toBe(false);
      expect(c119.nextBillingDate).toBe('2025-04-30');

      const c120 = catchUpAutoAdvance(baseSolar, '2025-05-01');
      expect(c120.advancedCycles).toBe(MAX_CATCHUP_CYCLES_SOLAR);
      expect(c120.hitCatchupCap).toBe(false);
      expect(c120.nextBillingDate).toBe('2025-05-01');

      const c121 = catchUpAutoAdvance(baseSolar, '2025-05-02');
      expect(c121.advancedCycles).toBe(MAX_CATCHUP_CYCLES_SOLAR);
      expect(c121.hitCatchupCap).toBe(true);
      expect(c121.nextBillingDate).toBe('2025-05-01');

      const l61 = catchUpAutoAdvance(
        {
          ...baseSolar,
          calendarType: 'lunar',
          intervalUnit: 'month',
          nextBillingDate: '2020-01-25',
        },
        '2026-01-01',
      );
      expect(l61.advancedCycles).toBe(MAX_CATCHUP_CYCLES_LUNAR);
      expect(l61.hitCatchupCap).toBe(true);
    });
  });

  describe('2. SSRF, channel secrets, redaction & API boundary bugs', () => {
    it('blocks standard obfuscated IPv4, IPv4-mapped IPv6, metadata, userinfo, and non-http schemes', () => {
      const blocked = [
        'http://2130706433/',
        'http://0x7f000001/',
        'http://0177.0.0.1/',
        'http://127.1/',
        'http://[::ffff:127.0.0.1]/',
        'http://[::ffff:7f00:1]/',
        'http://0.0.0.0/',
        'http://metadata.google.internal/',
        'http://127.0.0.1@example.com/',
        'file:///etc/passwd',
        'ftp://example.com/',
      ];
      for (const url of blocked) {
        expect(() => validateExternalUrl(url), `expected blocked: ${url}`).toThrow();
      }
    });

    it('[REGRESSION] blocks IPv6 transition addresses embedding private/loopback IPv4 (::/96, ::ffff:0:0/96, 64:ff9b::/96)', () => {
      const ipv6TransitionTargets = [
        'http://[::127.0.0.1]/',
        'http://[::7f00:1]/',
        'http://[::ffff:0:127.0.0.1]/',
        'http://[64:ff9b::127.0.0.1]/',
      ];
      for (const url of ipv6TransitionTargets) {
        expect(() => validateExternalUrl(url), `expected SSRF block for ${url}`).toThrow();
      }
    });

    it('[REGRESSION] redacts JSON-escaped secrets and overlapping secrets longest-first', () => {
      const secretWithQuotes = 'key"with\\quotes\nand\tctrl';
      const jsonEcho = JSON.stringify({ echoed: secretWithQuotes });
      const redactedJson = redactSecrets(jsonEcho, [secretWithQuotes]);
      expect(redactedJson).not.toContain('with\\\\quotes');
      expect(redactedJson).toContain('[REDACTED]');

      const overlap = redactSecrets('token=mysecret_extended_part', ['mysecret', 'mysecret_extended_part']);
      expect(overlap).toBe('token=[REDACTED]');
    });

    it('[REGRESSION] returns 400 VALIDATION_ERROR (not 500) when renewing lunar subscription past 2100', async () => {
      const db = new MockD1Database();
      const env: Bindings = { DB: db };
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

      const createRes = await app.request(
        'http://localhost/api/subscriptions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({
            name: 'Lunar Century Sub',
            calendarType: 'lunar',
            intervalValue: 1,
            intervalUnit: 'year',
            nextBillingDate: '2026-02-17',
          }),
        },
        env,
      );
      expect(createRes.status).toBe(201);
      const { subscription } = (await createRes.json()) as { subscription: { id: string } };

      const renewRes = await app.request(
        `http://localhost/api/subscriptions/${subscription.id}/renew`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ cycles: 120 }),
        },
        env,
      );
      expect(renewRes.status).toBe(400);
    });

    it('[REGRESSION] rejects SSRF URLs in channel configs during POST /api/restore', async () => {
      const db = new MockD1Database();
      const env: Bindings = { DB: db };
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

      const restoreRes = await app.request(
        'http://localhost/api/restore',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({
            mode: 'merge',
            backup: {
              version: 4,
              exportedAt: '2026-05-10T00:00:00.000Z',
              settings: { timezone: 'UTC', digestHour: 9, defaultCurrency: 'USD' },
              subscriptions: [],
              payments: [],
              channels: [
                {
                  id: 'webhook',
                  enabled: true,
                  config: { url: 'http://127.0.0.1:8080/internal', method: 'POST' },
                  updatedAt: '2026-05-10T00:00:00.000Z',
                },
              ],
            },
          }),
        },
        env,
      );
      expect(restoreRes.status).toBe(400);
    });
  });

  describe('3. Cron, timezone DST, overdueRepeatHours & concurrency', () => {
    it('handles digestHour 0, 23, and null across America/New_York (DST) and Asia/Tokyo', async () => {
      expect(localHourInTimezone(new Date('2026-05-10T04:00:00.000Z'), 'America/New_York')).toBe(0);
      expect(todayYmd(new Date('2026-05-10T03:00:00.000Z'), 'America/New_York')).toBe('2026-05-09');
      expect(localHourInTimezone(new Date('2026-05-10T03:00:00.000Z'), 'America/New_York')).toBe(23);
      expect(todayYmd(new Date('2026-05-09T15:00:00.000Z'), 'Asia/Tokyo')).toBe('2026-05-10');
      expect(localHourInTimezone(new Date('2026-05-09T15:00:00.000Z'), 'Asia/Tokyo')).toBe(0);
      expect(localHourInTimezone(new Date('2026-05-10T14:00:00.000Z'), 'Asia/Tokyo')).toBe(23);

      // Fall-back DST repeated hour 01:00 in America/New_York with digestHour=null fires only once
      const db = new MockD1Database();
      const env: Bindings = { DB: db };
      await upsertSettings(
        db,
        [
          ['timezone', 'America/New_York'],
          ['digest_hour', 'null'],
          ['default_currency', 'USD'],
          ['setup_completed', 'true'],
        ],
        '2026-01-01T00:00:00.000Z',
      );
      await upsertChannel(db, 'notifyx', true, { apiKey: 'dst-key-12345' }, '2026-01-01T00:00:00.000Z');
      await createSubscription(db, {
        id: 'sub-dst',
        name: 'DST Sub',
        category: '',
        status: 'active',
        renewalPolicy: 'auto_advance',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'month',
        endOfMonth: false,
        startDate: null,
        nextBillingDate: '2026-11-01',
        amount: 10,
        currency: 'USD',
        reminderOffsetsDays: [0],
        overdueRepeatHours: null,
        overdueAcknowledgedAt: null,
        notes: '',
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: '2026-10-01T00:00:00.000Z',
      });

      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
      const r1 = await runScheduler(env, new Date('2026-11-01T05:00:00.000Z'));
      const r2 = await runScheduler(env, new Date('2026-11-01T06:00:00.000Z'));
      expect(r1.sentCount).toBe(1);
      expect(r1.autoRenewedCount).toBe(0);
      expect(r2.sentCount).toBe(0);
      expect(r2.dedupedCount).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('computes overdueRepeatHours buckets strictly on epochHour % repeatHours boundaries', () => {
      const sub = {
        id: 'sub-b',
        status: 'active' as const,
        nextBillingDate: '2026-05-01',
        reminderOffsetsDays: [] as number[],
        overdueRepeatHours: 6,
        overdueAcknowledgedAt: null,
      };
      const baseHour = Math.floor(Date.parse('2026-05-10T00:00:00.000Z') / 3_600_000);
      const alignedHour = baseHour - (baseHour % 6);

      const eBefore = evaluateSubscriptionReminders({
        subscription: sub,
        today: '2026-05-10',
        localHour: 0,
        digestHour: 9,
        now: new Date((alignedHour - 1) * 3_600_000),
      });
      const eExact = evaluateSubscriptionReminders({
        subscription: sub,
        today: '2026-05-10',
        localHour: 0,
        digestHour: 9,
        now: new Date(alignedHour * 3_600_000),
      });
      const eNext = evaluateSubscriptionReminders({
        subscription: sub,
        today: '2026-05-10',
        localHour: 0,
        digestHour: 9,
        now: new Date((alignedHour + 6) * 3_600_000),
      });

      expect(eBefore.candidates[0]).toMatchObject({ bucket: alignedHour / 6 - 1 });
      expect(eExact.candidates[0]).toMatchObject({ bucket: alignedHour / 6 });
      expect(eNext.candidates[0]).toMatchObject({ bucket: alignedHour / 6 + 1 });
    });

    it('keeps auto_advance payment_records idempotent under concurrent runScheduler calls', async () => {
      const db = new MockD1Database();
      const env: Bindings = { DB: db };
      await upsertSettings(
        db,
        [
          ['timezone', 'Asia/Tokyo'],
          ['digest_hour', '23'],
          ['default_currency', 'JPY'],
          ['setup_completed', 'true'],
        ],
        '2026-01-01T00:00:00.000Z',
      );
      await upsertChannel(db, 'notifyx', true, { apiKey: 'ty-key-12345' }, '2026-01-01T00:00:00.000Z');
      await createSubscription(db, {
        id: 'sub-conc',
        name: 'Concurrent Auto Sub',
        category: '',
        status: 'active',
        renewalPolicy: 'auto_advance',
        calendarType: 'solar',
        intervalValue: 1,
        intervalUnit: 'day',
        endOfMonth: false,
        startDate: null,
        nextBillingDate: '2026-05-08',
        amount: 100,
        currency: 'JPY',
        reminderOffsetsDays: [0],
        overdueRepeatHours: null,
        overdueAcknowledgedAt: null,
        notes: '',
        createdAt: '2026-04-08T00:00:00.000Z',
        updatedAt: '2026-04-08T00:00:00.000Z',
      });

      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
      const now = new Date('2026-05-10T14:00:00.000Z');
      await Promise.all([runScheduler(env, now), runScheduler(env, now)]);

      const payments = await listAllPayments(db);
      expect(payments).toHaveLength(2);
    });
  });
});
