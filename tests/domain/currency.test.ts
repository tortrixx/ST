import { describe, expect, it } from 'vitest';
import {
  FALLBACK_EXCHANGE_RATES,
  computeActualSpentInTimezone,
  computeMrrAndArr,
  convertCurrency,
  normalizeToMonthly,
} from '@/domain';

describe('currency conversion and financial normalization', () => {
  const rates = {
    base: 'CNY',
    rates: {
      CNY: 1,
      USD: 0.14,
      EUR: 0.125,
    },
  };

  it('converts across currencies using base rates and falls back safely', () => {
    expect(convertCurrency(100, 'CNY', 'CNY', rates)).toBe(100);
    expect(convertCurrency(14, 'USD', 'CNY', rates)).toBeCloseTo(100, 6);
    expect(convertCurrency(14, 'USD', 'EUR', rates)).toBeCloseTo(12.5, 6);
    // HKD falls back to FALLBACK_EXCHANGE_RATES when omitted from custom table with same base
    expect(convertCurrency(100, 'CNY', 'HKD', rates)).toBeCloseTo(
      100 * FALLBACK_EXCHANGE_RATES.rates.HKD,
      6,
    );
    expect(() => convertCurrency(10, 'CNY', 'XYZ', rates)).toThrow(RangeError);
  });

  it('normalizes day, month, and year intervals to monthly cost', () => {
    expect(normalizeToMonthly(100, 1, 'month', 'CNY', 'CNY', rates)).toBeCloseTo(100, 6);
    expect(normalizeToMonthly(120, 1, 'year', 'CNY', 'CNY', rates)).toBeCloseTo(10, 6);
    expect(normalizeToMonthly(14, 7, 'day', 'USD', 'CNY', rates)).toBeCloseTo(
      (100 * (365 / 12)) / 7,
      6,
    );
  });

  it('computes MRR and ARR excluding paused, canceled, and null-amount subscriptions', () => {
    const { mrrNormalized, arrNormalized } = computeMrrAndArr(
      [
        { status: 'active', amount: 14, currency: 'USD', intervalValue: 1, intervalUnit: 'month' }, // 100 CNY/mo
        { status: 'active', amount: 240, currency: 'CNY', intervalValue: 1, intervalUnit: 'year' }, // 20 CNY/mo
        { status: 'active', amount: null, currency: 'CNY', intervalValue: 1, intervalUnit: 'month' },
        { status: 'paused', amount: 500, currency: 'CNY', intervalValue: 1, intervalUnit: 'month' },
        { status: 'canceled', amount: 500, currency: 'CNY', intervalValue: 1, intervalUnit: 'month' },
      ],
      'CNY',
      rates,
    );

    expect(mrrNormalized).toBeCloseTo(120, 6);
    expect(arrNormalized).toBeCloseTo(1440, 6);
  });

  it('computes actual spent in month/year using target timezone boundaries', () => {
    const now = new Date('2025-04-01T10:00:00.000Z');
    const payments = [
      // 2025-03-31 16:30 UTC is 2025-04-01 00:30 in Asia/Shanghai -> counts for April!
      { paidAt: '2025-03-31T16:30:00.000Z', amount: 14, currency: 'USD' }, // 100 CNY
      // 2025-03-31 15:30 UTC is 2025-03-31 23:30 in Asia/Shanghai -> March (year only)
      { paidAt: '2025-03-31T15:30:00.000Z', amount: 50, currency: 'CNY' },
      // 2024 payment -> excluded from both
      { paidAt: '2024-12-31T15:00:00.000Z', amount: 999, currency: 'CNY' },
      // Null amount -> ignored
      { paidAt: '2025-04-01T02:00:00.000Z', amount: null, currency: 'CNY' },
    ];

    const shanghai = computeActualSpentInTimezone(payments, now, 'Asia/Shanghai', 'CNY', rates);
    expect(shanghai.actualSpentThisMonth).toBeCloseTo(100, 6);
    expect(shanghai.actualSpentThisYear).toBeCloseTo(150, 6);
  });
});
