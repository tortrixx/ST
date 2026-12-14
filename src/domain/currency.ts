import { localYearMonthInTimezone } from './time';
import type { ExchangeRates, IntervalUnit, PaymentRecord, Subscription } from './types';

export const SUPPORTED_CURRENCIES = [
  'CNY',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'HKD',
  'TWD',
  'SGD',
  'AUD',
  'CAD',
  'KRW',
] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const FALLBACK_EXCHANGE_RATES: ExchangeRates = {
  base: 'CNY',
  rates: {
    CNY: 1,
    USD: 0.138,
    EUR: 0.128,
    GBP: 0.109,
    JPY: 21.1,
    HKD: 1.075,
    TWD: 4.48,
    SGD: 0.186,
    AUD: 0.217,
    CAD: 0.197,
    KRW: 198.5,
  },
  fetchedAt: '2026-01-01T00:00:00.000Z',
};

function resolveRate(
  code: string,
  ratesTable: Pick<ExchangeRates, 'base' | 'rates'>,
): number {
  const base = ratesTable.base.trim().toUpperCase();
  if (code === base) return 1;

  const direct = ratesTable.rates[code];
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
    return direct;
  }

  if (base === FALLBACK_EXCHANGE_RATES.base) {
    const fallback = FALLBACK_EXCHANGE_RATES.rates[code];
    if (typeof fallback === 'number' && Number.isFinite(fallback) && fallback > 0) {
      return fallback;
    }
  }

  throw new RangeError(`Missing exchange rate for currency "${code}" (base "${base}")`);
}

export function convertCurrency(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  ratesTable: Pick<ExchangeRates, 'base' | 'rates'> = FALLBACK_EXCHANGE_RATES,
): number {
  if (!Number.isFinite(amount)) {
    throw new RangeError(`Amount must be a finite number: ${amount}`);
  }
  const from = fromCurrency.trim().toUpperCase();
  const to = toCurrency.trim().toUpperCase();
  if (from === to) return amount;

  const fromRate = resolveRate(from, ratesTable);
  const toRate = resolveRate(to, ratesTable);
  return (amount / fromRate) * toRate;
}

export function normalizeToMonthly(
  amount: number,
  intervalValue: number,
  intervalUnit: IntervalUnit,
  currency: string,
  defaultCurrency: string,
  ratesTable: Pick<ExchangeRates, 'base' | 'rates'> = FALLBACK_EXCHANGE_RATES,
): number {
  if (!Number.isFinite(intervalValue) || intervalValue <= 0) {
    throw new RangeError(`intervalValue must be positive: ${intervalValue}`);
  }
  const converted = convertCurrency(amount, currency, defaultCurrency, ratesTable);
  switch (intervalUnit) {
    case 'day':
      return (converted * (365 / 12)) / intervalValue;
    case 'month':
      return converted / intervalValue;
    case 'year':
      return converted / (12 * intervalValue);
  }
}

export function computeMrrAndArr(
  subscriptions: Array<
    Pick<Subscription, 'status' | 'amount' | 'currency' | 'intervalValue' | 'intervalUnit'>
  >,
  defaultCurrency: string,
  ratesTable: Pick<ExchangeRates, 'base' | 'rates'> = FALLBACK_EXCHANGE_RATES,
): { mrrNormalized: number; arrNormalized: number } {
  let mrrNormalized = 0;
  for (const sub of subscriptions) {
    if (sub.status !== 'active') continue;
    if (sub.amount === null || !Number.isFinite(sub.amount)) continue;
    try {
      mrrNormalized += normalizeToMonthly(
        sub.amount,
        sub.intervalValue,
        sub.intervalUnit,
        sub.currency,
        defaultCurrency,
        ratesTable,
      );
    } catch {
      // Malformed legacy rows (unsupported currency, invalid interval) must not break the dashboard.
      continue;
    }
  }
  return {
    mrrNormalized,
    arrNormalized: mrrNormalized * 12,
  };
}

export function computeActualSpentInTimezone(
  payments: Array<Pick<PaymentRecord, 'paidAt' | 'amount' | 'currency'>>,
  now: Date,
  timezone: string,
  defaultCurrency: string,
  ratesTable: Pick<ExchangeRates, 'base' | 'rates'> = FALLBACK_EXCHANGE_RATES,
): { actualSpentThisMonth: number; actualSpentThisYear: number } {
  const current = localYearMonthInTimezone(now, timezone);
  let actualSpentThisMonth = 0;
  let actualSpentThisYear = 0;

  for (const payment of payments) {
    if (payment.amount === null || !Number.isFinite(payment.amount)) continue;
    let paidLocal: { year: number; month: number; ymd: string };
    try {
      paidLocal = localYearMonthInTimezone(payment.paidAt, timezone);
    } catch {
      // Skip malformed rows with unparseable paidAt timestamps.
      continue;
    }
    if (paidLocal.year !== current.year) continue;

    let converted: number;
    try {
      converted = convertCurrency(payment.amount, payment.currency, defaultCurrency, ratesTable);
    } catch {
      continue;
    }
    actualSpentThisYear += converted;
    if (paidLocal.month === current.month) {
      actualSpentThisMonth += converted;
    }
  }

  return {
    actualSpentThisMonth,
    actualSpentThisYear,
  };
}
