import { Hono } from 'hono';
import {
  EXPIRY_WINDOW_DAYS,
  computeActualSpentInTimezone,
  computeMrrAndArr,
  normalizeToMonthly,
  todayYmd,
} from '../../domain/index';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import {
  getAppSettings,
  getExchangeRatesWithCache,
  getLatestSchedulerRun,
  listAllPayments,
  listSubscriptions,
} from '../db/repositories';
import { toSubscriptionDto, type SubscriptionDto } from './subscriptions';

export const dashboardRoutes = new Hono<AppEnv>();
dashboardRoutes.use('*', requireAuth);

dashboardRoutes.get('/', async (c) => {
  const now = new Date();
  const [settings, subs, payments, latestSchedulerRun, exchangeRates] = await Promise.all([
    getAppSettings(c.env.DB),
    listSubscriptions(c.env.DB),
    listAllPayments(c.env.DB),
    getLatestSchedulerRun(c.env.DB),
    getExchangeRatesWithCache(c.env.DB, now),
  ]);

  const today = todayYmd(now, settings.timezone);
  const dtos = subs.map((s) => toSubscriptionDto(s, today));

  const { mrrNormalized, arrNormalized } = computeMrrAndArr(
    subs,
    settings.defaultCurrency,
    exchangeRates,
  );
  const { actualSpentThisMonth, actualSpentThisYear } = computeActualSpentInTimezone(
    payments,
    now,
    settings.timezone,
    settings.defaultCurrency,
    exchangeRates,
  );

  let active = 0;
  let paused = 0;
  let canceled = 0;
  let overdue = 0;
  const upcoming7Days: SubscriptionDto[] = [];
  const upcoming30Days: SubscriptionDto[] = [];
  const categoryMap = new Map<string, { count: number; mrrNormalized: number }>();

  for (const dto of dtos) {
    if (dto.status === 'active') {
      active += 1;
      if (dto.daysRemaining < 0) {
        overdue += 1;
      } else {
        if (dto.daysRemaining <= EXPIRY_WINDOW_DAYS) {
          upcoming7Days.push(dto);
        }
        if (dto.daysRemaining <= 30) {
          upcoming30Days.push(dto);
        }
      }

      const catKey = dto.category.trim() || 'Uncategorized';
      const entry = categoryMap.get(catKey) ?? { count: 0, mrrNormalized: 0 };
      entry.count += 1;
      if (dto.amount !== null && Number.isFinite(dto.amount)) {
        try {
          entry.mrrNormalized += normalizeToMonthly(
            dto.amount,
            dto.intervalValue,
            dto.intervalUnit,
            dto.currency,
            settings.defaultCurrency,
            exchangeRates,
          );
        } catch {
          // Malformed legacy rows must not 500 the dashboard; count the subscription only.
        }
      }
      categoryMap.set(catKey, entry);
    } else if (dto.status === 'paused') {
      paused += 1;
    } else {
      canceled += 1;
    }
  }

  upcoming7Days.sort((a, b) => a.daysRemaining - b.daysRemaining);
  upcoming30Days.sort((a, b) => a.daysRemaining - b.daysRemaining);

  const categoryBreakdown = Array.from(categoryMap.entries())
    .map(([category, val]) => ({
      category,
      count: val.count,
      mrrNormalized: val.mrrNormalized,
      arrNormalized: val.mrrNormalized * 12,
    }))
    .sort((a, b) => b.mrrNormalized - a.mrrNormalized);

  return c.json({
    defaultCurrency: settings.defaultCurrency,
    timezone: settings.timezone,
    today,
    mrrNormalized,
    arrNormalized,
    actualSpentThisMonth,
    actualSpentThisYear,
    counts: {
      active,
      paused,
      canceled,
      overdue,
      dueWithin7Days: upcoming7Days.length,
      dueWithin30Days: upcoming30Days.length,
    },
    upcoming7Days,
    upcoming30Days,
    categoryBreakdown,
    exchangeRates,
    latestSchedulerRun,
  });
});
