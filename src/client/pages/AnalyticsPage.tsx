import * as React from 'react';
import type { DashboardDto, SubscriptionDto } from '@/client/api/client';
import { formatMoney, ymdToLocalDate } from '@/client/lib/format';
import { convertCurrency } from '@/domain/currency';
import { addDaysYmd } from '@/domain/time';
import { Badge } from '@/components/fabricui/badge';
import {
  BarChart,
  ChartCard,
  ChartFigure,
  ChartHeader,
  ChartLegend,
  ChartRange,
  ChartTitle,
  LineChart,
  type ChartSeries,
} from '@/components/fabricui/chart';

export interface AnalyticsPageProps {
  dashboard: DashboardDto | null;
  subscriptions: SubscriptionDto[];
  theme: 'dark' | 'light';
}

export function AnalyticsPage({ dashboard, subscriptions, theme }: AnalyticsPageProps) {
  const [horizon, setHorizon] = React.useState<number>(30);

  const primaryHex = theme === 'dark' ? '#e0e0e0' : '#1e1e1e';
  const secondaryHex = theme === 'dark' ? '#8c8c8c' : '#737373';
  const defaultCur = dashboard?.defaultCurrency ?? 'CNY';

  const safeConvert = React.useCallback(
    (amount: number, fromCurrency: string) => {
      try {
        return convertCurrency(amount, fromCurrency, defaultCur, dashboard?.exchangeRates);
      } catch {
        return amount;
      }
    },
    [defaultCur, dashboard?.exchangeRates],
  );

  // Upcoming cashflow over next 7D or 30D (daily due + cumulative)
  const cashflow = React.useMemo(() => {
    const today = dashboard?.today ?? new Date().toISOString().slice(0, 10);
    const labels: Date[] = [];
    const dailyValues: number[] = [];
    const cumulativeValues: number[] = [];

    const bucketByYmd = new Map<string, number>();
    for (const sub of subscriptions) {
      if (sub.status !== 'active' || sub.amount === null) continue;
      if (sub.daysRemaining < 0 || sub.daysRemaining >= horizon) continue;
      const converted = safeConvert(sub.amount, sub.currency);
      bucketByYmd.set(
        sub.nextBillingDate,
        (bucketByYmd.get(sub.nextBillingDate) ?? 0) + converted,
      );
    }

    let running = 0;
    for (let i = 0; i < horizon; i++) {
      const ymd = addDaysYmd(today, i);
      const dayVal = Math.round((bucketByYmd.get(ymd) ?? 0) * 100) / 100;
      running = Math.round((running + dayVal) * 100) / 100;
      labels.push(ymdToLocalDate(ymd) ?? new Date());
      dailyValues.push(dayVal);
      cumulativeValues.push(running);
    }

    const series: ChartSeries[] = [
      {
        name: 'Cumulative due',
        values: cumulativeValues,
        color: primaryHex,
        area: true,
      },
      {
        name: 'Daily due',
        values: dailyValues,
        color: secondaryHex,
      },
    ];

    return { labels, series, totalDue: running };
  }, [dashboard?.today, subscriptions, horizon, safeConvert, primaryHex, secondaryHex]);

  // Category MRR breakdown
  const categoryChart = React.useMemo(() => {
    const rows = (dashboard?.categoryBreakdown ?? []).filter((c) => c.mrrNormalized > 0);
    const sorted = [...rows].sort((a, b) => b.mrrNormalized - a.mrrNormalized).slice(0, 10);
    return {
      labels: sorted.map((c) => c.category || 'Uncategorized'),
      values: sorted.map((c) => Math.round(c.mrrNormalized * 100) / 100),
    };
  }, [dashboard?.categoryBreakdown]);

  // MRR vs Actual Spend comparison
  const spendChart = React.useMemo(() => {
    const mrr = Math.round((dashboard?.mrrNormalized ?? 0) * 100) / 100;
    const monthActual = Math.round((dashboard?.actualSpentThisMonth ?? 0) * 100) / 100;
    const yearMonthlyAvg =
      Math.round(((dashboard?.actualSpentThisYear ?? 0) / 12) * 100) / 100;
    const due30 = Math.round(cashflow.totalDue * 100) / 100;

    return {
      labels: ['MRR', 'Paid (Mo)', 'YTD Avg', `Next ${horizon}d`],
      values: [mrr, monthActual, yearMonthlyAvg, due30],
    };
  }, [dashboard, cashflow.totalDue, horizon]);

  const fmtMoney = React.useCallback(
    (v: number) => formatMoney(v, defaultCur),
    [defaultCur],
  );

  return (
    <>
      <div className="st-page-head">
        <div>
          <h1 className="st-page-head__title">Analytics</h1>
          <p className="st-page-head__sub">
            Normalized monthly commitment vs. actual payment ledger in {defaultCur}.
          </p>
        </div>
        <Badge size="md">
          {dashboard?.exchangeRates?.source
            ? `Rates: ${dashboard.exchangeRates.source}`
            : 'Normalized view'}
        </Badge>
      </div>

      <div className="st-charts-grid">
        {/* Upcoming 7d / 30d Cashflow */}
        <ChartCard className="st-chart-full">
          <ChartHeader>
            <div>
              <ChartTitle>Upcoming {horizon}-day cashflow schedule</ChartTitle>
              <ChartFigure hero className="tabular">
                {formatMoney(cashflow.totalDue, defaultCur)}{' '}
                <small>projected across {horizon}d</small>
              </ChartFigure>
              <ChartLegend
                items={[
                  { name: 'Cumulative due', color: primaryHex },
                  { name: 'Daily due', color: secondaryHex },
                ]}
              />
            </div>
            <ChartRange
              options={[
                { value: 7, label: '7D' },
                { value: 30, label: '30D' },
              ]}
              value={horizon}
              onValueChange={setHorizon}
              label="Cashflow horizon"
            />
          </ChartHeader>
          <LineChart
            labels={cashflow.labels}
            series={cashflow.series}
            format={fmtMoney}
            ticks={horizon === 7 ? 'all' : 'days'}
            title={`Upcoming ${horizon}-day projected subscription renewals`}
          />
        </ChartCard>

        {/* MRR by Category */}
        <ChartCard>
          <ChartHeader>
            <div>
              <ChartTitle>Monthly recurring spend by category</ChartTitle>
              <ChartFigure className="tabular">
                {formatMoney(dashboard?.mrrNormalized ?? 0, defaultCur)} <small>/ mo</small>
              </ChartFigure>
            </div>
          </ChartHeader>
          {categoryChart.labels.length === 0 ? (
            <p style={{ margin: '24px 0', fontSize: 13, color: 'var(--fabric-text-dim)' }}>
              Add active subscriptions with amounts to see category breakdown.
            </p>
          ) : (
            <BarChart
              labels={categoryChart.labels}
              values={categoryChart.values}
              color={primaryHex}
              name="MRR"
              format={fmtMoney}
              title="MRR by Category"
            />
          )}
        </ChartCard>

        {/* MRR vs Actual Spend */}
        <ChartCard>
          <ChartHeader>
            <div>
              <ChartTitle>Run-rate vs. actual spend</ChartTitle>
              <ChartFigure className="tabular">
                {formatMoney(dashboard?.actualSpentThisMonth ?? 0, defaultCur)}{' '}
                <small>paid this month</small>
              </ChartFigure>
            </div>
          </ChartHeader>
          <BarChart
            labels={spendChart.labels}
            values={spendChart.values}
            color={secondaryHex}
            name="Amount"
            format={fmtMoney}
            title="MRR vs Actual Spend"
          />
        </ChartCard>
      </div>

      {/* Category Summary */}
      <section className="st-panel">
        <div className="st-panel__head">
          <div>
            <h2 className="st-panel__title">Category Breakdown</h2>
            <p className="st-panel__sub">Normalized monthly and annual commitment per group.</p>
          </div>
        </div>
        {dashboard && dashboard.categoryBreakdown.length > 0 ? (
          <div className="st-log-table-wrap">
            <table className="st-log-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Active</th>
                  <th style={{ textAlign: 'right' }}>MRR</th>
                  <th style={{ textAlign: 'right' }}>ARR</th>
                </tr>
              </thead>
              <tbody>
                {dashboard.categoryBreakdown.map((row) => (
                  <tr key={row.category || '__empty'}>
                    <td>{row.category || 'Uncategorized'}</td>
                    <td className="tabular">{row.count}</td>
                    <td className="tabular" style={{ textAlign: 'right' }}>
                      {formatMoney(row.mrrNormalized, defaultCur)}
                    </td>
                    <td className="tabular" style={{ textAlign: 'right' }}>
                      {formatMoney(row.arrNormalized, defaultCur)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--fabric-text-dim)' }}>
            No active categories yet.
          </p>
        )}
      </section>
    </>
  );
}
