import * as React from 'react';
import type { DashboardDto, SubscriptionDto } from '@/client/api/client';
import { useT } from '@/client/i18n';
import {
  formatCategoryLabel,
  formatCategoryShortLabel,
  formatMoney,
  ymdToLocalDate,
} from '@/client/lib/format';
import { convertCurrency } from '@/domain/currency';
import { addDaysYmd } from '@/domain/time';
import { Badge } from '@/components/fabricui/badge';
import { Skeleton } from '@/components/fabricui/skeleton';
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
  loading?: boolean;
}

const RATE_SOURCE_KEYS: Record<
  string,
  'analytics.rates.live' | 'analytics.rates.cache' | 'analytics.rates.fallback'
> = {
  live: 'analytics.rates.live',
  cache: 'analytics.rates.cache',
  fallback: 'analytics.rates.fallback',
};

/**
 * Category bar chart labels are plain text pills with a fixed min width, so on
 * narrow screens (or when many categories share the axis) adjacent pills can
 * collide. Estimate the available slot from the viewport and shrink labels to
 * fit without touching their neighbours.
 */
const CATEGORY_PLOT_CHROME_X = 114; // chart card padding (40) + plot gutters (74)
const BAR_PILL_MIN_WIDTH = 38;
const BAR_PILL_PADDING_X = 12;
const BAR_PILL_ELLIPSIS_WIDTH = 13;
const BAR_PILL_GAP_PX = 2;
const BAR_LATIN_CHAR_WIDTH = 6.6;
const BAR_CJK_CHAR_WIDTH = 11.5;

function useViewportWidth(): number {
  const [width, setWidth] = React.useState(() =>
    typeof window === 'undefined' ? 1440 : window.innerWidth,
  );
  React.useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}

function estimateCategoryPlotWidth(viewportWidth: number): number {
  if (viewportWidth <= 920) {
    const mainPadding = viewportWidth <= 640 ? 14 : 24;
    return Math.max(0, viewportWidth - mainPadding * 2 - CATEGORY_PLOT_CHROME_X);
  }
  const contentWidth = Math.min(viewportWidth, 1240) - 48;
  const cardWidth = (contentWidth - 14) / 2;
  return Math.max(0, cardWidth - CATEGORY_PLOT_CHROME_X);
}

function isWideChar(ch: string): boolean {
  return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch);
}

function labelTextWidth(text: string): number {
  let width = 0;
  for (const ch of Array.from(text)) {
    width += isWideChar(ch) ? BAR_CJK_CHAR_WIDTH : BAR_LATIN_CHAR_WIDTH;
  }
  return width;
}

function pillWidth(text: string): number {
  return Math.max(BAR_PILL_MIN_WIDTH, BAR_PILL_PADDING_X + labelTextWidth(text));
}

/**
 * Shrink a chart label to fit `maxPillWidth`. Prefers keeping a clean leading word
 * (e.g. "AI 开发" → "AI…") over cutting mid-word; otherwise truncates with "…".
 */
function compactBarLabel(label: string, maxPillWidth: number): string {
  if (maxPillWidth <= 0 || pillWidth(label) <= maxPillWidth) return label;
  const chars = Array.from(label);
  const contentBudget = maxPillWidth - BAR_PILL_PADDING_X - BAR_PILL_ELLIPSIS_WIDTH;
  const space = label.lastIndexOf(' ');
  if (space > 0 && contentBudget > 0) {
    const head = label.slice(0, space).trim();
    const headWidth = labelTextWidth(head);
    if (
      headWidth >= 8 &&
      headWidth <= contentBudget &&
      !/[&\-–—/,]$/.test(head)
    ) {
      return `${head}…`;
    }
  }
  let out = '';
  let width = 0;
  for (const ch of chars) {
    const w = isWideChar(ch) ? BAR_CJK_CHAR_WIDTH : BAR_LATIN_CHAR_WIDTH;
    if (width + w > contentBudget) break;
    out += ch;
    width += w;
  }
  const base = out.replace(/[\s&\-–—/,]+$/, '');
  return base ? `${base}…` : `${chars[0] ?? ''}…`;
}

export function AnalyticsPage({ dashboard, subscriptions, theme, loading = false }: AnalyticsPageProps) {
  const t = useT();
  const viewportWidth = useViewportWidth();
  const [horizon, setHorizon] = React.useState<number>(30);

  const primaryHex = theme === 'dark' ? '#f2f2f2' : '#202124';
  const secondaryHex = theme === 'dark' ? '#a0a0a0' : '#737373';
  const defaultCur = dashboard?.defaultCurrency ?? 'CNY';

  const safeConvert = React.useCallback(
    (amount: number, fromCurrency: string) => {
      try {
        return convertCurrency(amount, fromCurrency, defaultCur, dashboard?.exchangeRates);
      } catch {
        return null;
      }
    },
    [defaultCur, dashboard?.exchangeRates],
  );

  // Upcoming cashflow for due dates within the next 7 or 30 days, inclusive of
  // today — the same window as the Overview KPI counts (daysRemaining <= horizon).
  const cashflow = React.useMemo(() => {
    const today = dashboard?.today ?? new Date().toISOString().slice(0, 10);
    const labels: Date[] = [];
    const dailyValues: number[] = [];
    const cumulativeValues: number[] = [];

    let skipped = 0;
    const bucketByYmd = new Map<string, number>();
    for (const sub of subscriptions) {
      if (sub.status !== 'active' || sub.amount === null) continue;
      if (sub.daysRemaining < 0 || sub.daysRemaining > horizon) continue;
      const converted = safeConvert(sub.amount, sub.currency);
      if (converted === null || !Number.isFinite(converted)) {
        skipped++;
        continue;
      }
      bucketByYmd.set(
        sub.nextBillingDate,
        (bucketByYmd.get(sub.nextBillingDate) ?? 0) + converted,
      );
    }

    let running = 0;
    for (let i = 0; i <= horizon; i++) {
      const ymd = addDaysYmd(today, i);
      const dayVal = Math.round((bucketByYmd.get(ymd) ?? 0) * 100) / 100;
      running = Math.round((running + dayVal) * 100) / 100;
      labels.push(ymdToLocalDate(ymd) ?? new Date());
      dailyValues.push(dayVal);
      cumulativeValues.push(running);
    }

    const series: ChartSeries[] = [
      {
        name: t('analytics.series.cumulative'),
        values: cumulativeValues,
        color: primaryHex,
        area: true,
      },
      {
        name: t('analytics.series.daily'),
        values: dailyValues,
        color: secondaryHex,
        dashed: true,
      },
    ];

    return { labels, series, totalDue: running, skipped };
  }, [dashboard?.today, subscriptions, horizon, safeConvert, primaryHex, secondaryHex, t]);

  // Category MRR breakdown
  const categoryChart = React.useMemo(() => {
    const rows = (dashboard?.categoryBreakdown ?? []).filter((c) => c.mrrNormalized > 0);
    // Narrow screens cannot fit more than ~5 x-pills without collisions; the table below still
    // lists every category, so the chart shows the top spend categories only there.
    const maxBars = viewportWidth <= 640 ? 5 : 10;
    const sorted = [...rows]
      .sort((a, b) => b.mrrNormalized - a.mrrNormalized)
      .slice(0, maxBars);
    const slotWidth = estimateCategoryPlotWidth(viewportWidth) / Math.max(1, sorted.length);
    const maxLabelWidth = slotWidth - BAR_PILL_GAP_PX;
    return {
      labels: sorted.map((c) => compactBarLabel(formatCategoryShortLabel(c.category), maxLabelWidth)),
      values: sorted.map((c) => Math.round(c.mrrNormalized * 100) / 100),
    };
  }, [dashboard?.categoryBreakdown, t, viewportWidth]);

  // MRR vs Actual Spend comparison
  const spendChart = React.useMemo(() => {
    const mrr = Math.round((dashboard?.mrrNormalized ?? 0) * 100) / 100;
    const monthActual = Math.round((dashboard?.actualSpentThisMonth ?? 0) * 100) / 100;
    const monthsElapsed = Number(dashboard?.today.slice(5, 7)) || 1;
    const yearMonthlyAvg =
      Math.round(((dashboard?.actualSpentThisYear ?? 0) / monthsElapsed) * 100) / 100;
    const dueInWindow = Math.round(cashflow.totalDue * 100) / 100;
    const ytdLabel =
      viewportWidth <= 400
        ? t('analytics.spend.label.ytdShort')
        : t('analytics.spend.label.ytdAvg');

    return {
      labels: [
        t('analytics.spend.label.mrr'),
        t('analytics.spend.label.paidMonth'),
        ytdLabel,
        t('analytics.spend.label.nextDays', { days: horizon }),
      ],
      values: [mrr, monthActual, yearMonthlyAvg, dueInWindow],
    };
  }, [dashboard, cashflow.totalDue, horizon, t, viewportWidth]);

  const fmtMoney = React.useCallback(
    (v: number) => formatMoney(v, defaultCur),
    [defaultCur],
  );

  const rateSource = dashboard?.exchangeRates?.source;
  const rateSourceKey = rateSource ? RATE_SOURCE_KEYS[rateSource] : undefined;
  const rateBadge = rateSource
    ? t('analytics.rates', { source: rateSourceKey ? t(rateSourceKey) : rateSource })
    : t('analytics.normalizedView');

  return (
    <>
      <div className="st-page-head">
        <div className="st-page-head__main">
          <h1 className="st-page-head__title">{t('analytics.title')}</h1>
          <p className="st-page-head__sub">
            {t('analytics.subtitle', { currency: defaultCur })}
          </p>
        </div>
        <div className="st-page-head__actions">
          <Badge size="md">{rateBadge}</Badge>
        </div>
      </div>

      {loading && !dashboard ? (
        <div className="st-charts-grid">
          <section className="st-panel st-chart-full">
            <Skeleton shape="line" width="35%" />
            <Skeleton shape="block" height={220} />
          </section>
          <section className="st-panel">
            <Skeleton shape="line" width="45%" />
            <Skeleton shape="block" height={180} />
          </section>
          <section className="st-panel">
            <Skeleton shape="line" width="45%" />
            <Skeleton shape="block" height={180} />
          </section>
        </div>
      ) : (
        <>
          <div className="st-charts-grid">
        {/* Upcoming 7d / 30d Cashflow */}
        <ChartCard className="st-chart-full">
          <ChartHeader>
            <div>
              <ChartTitle>{t('analytics.cashflow.title', { days: horizon })}</ChartTitle>
              <ChartFigure hero className="tabular">
                {formatMoney(cashflow.totalDue, defaultCur)}{' '}
                <small>{t('analytics.cashflow.projected', { days: horizon })}</small>
              </ChartFigure>
              <ChartLegend items={cashflow.series} />
              {cashflow.skipped > 0 && (
                <p role="status" className="st-panel__sub">
                  {t('analytics.cashflow.skipped', { count: cashflow.skipped })}
                </p>
              )}
            </div>
            <ChartRange
              options={[
                { value: 7, label: t('analytics.range.days7') },
                { value: 30, label: t('analytics.range.days30') },
              ]}
              value={horizon}
              onValueChange={setHorizon}
              label={t('analytics.cashflow.rangeLabel')}
            />
          </ChartHeader>
          <LineChart
            labels={cashflow.labels}
            series={cashflow.series}
            format={fmtMoney}
            ticks={horizon === 7 ? 'all' : 'days'}
            title={t('analytics.cashflow.chartTitle', { days: horizon })}
          />
        </ChartCard>

        {/* MRR by Category */}
        <ChartCard>
          <ChartHeader>
            <div>
              <ChartTitle>{t('analytics.category.title')}</ChartTitle>
              <ChartFigure className="tabular">
                {formatMoney(dashboard?.mrrNormalized ?? 0, defaultCur)}{' '}
                <small>{t('analytics.category.perMonth')}</small>
              </ChartFigure>
            </div>
          </ChartHeader>
          {categoryChart.labels.length === 0 ? (
            <p className="st-panel-empty">
              {t('analytics.category.empty')}
            </p>
          ) : (
            <BarChart
              labels={categoryChart.labels}
              values={categoryChart.values}
              color={primaryHex}
              name="MRR"
              format={fmtMoney}
              title={t('analytics.category.chartTitle')}
            />
          )}
        </ChartCard>

        {/* MRR vs Actual Spend */}
        <ChartCard>
          <ChartHeader>
            <div>
              <ChartTitle>{t('analytics.spend.title')}</ChartTitle>
              <ChartFigure className="tabular">
                {formatMoney(dashboard?.actualSpentThisMonth ?? 0, defaultCur)}{' '}
                <small>{t('analytics.spend.paidThisMonth')}</small>
              </ChartFigure>
            </div>
          </ChartHeader>
          <BarChart
            labels={spendChart.labels}
            values={spendChart.values}
            color={secondaryHex}
            name={t('analytics.spend.amountName')}
            format={fmtMoney}
            title={t('analytics.spend.chartTitle')}
          />
        </ChartCard>
      </div>

      {/* Category Summary */}
      <section className="st-panel">
        <div className="st-panel__head">
          <div>
            <h2 className="st-panel__title">{t('analytics.table.title')}</h2>
            <p className="st-panel__sub">{t('analytics.table.sub')}</p>
          </div>
        </div>
        {dashboard && dashboard.categoryBreakdown.length > 0 ? (
          <div className="st-log-table-wrap">
            <table className="st-log-table">
              <thead>
                <tr>
                  <th>{t('analytics.table.category')}</th>
                  <th>{t('analytics.table.active')}</th>
                  <th style={{ textAlign: 'right' }}>{t('analytics.table.mrr')}</th>
                  <th style={{ textAlign: 'right' }}>{t('analytics.table.arr')}</th>
                </tr>
              </thead>
              <tbody>
                {dashboard.categoryBreakdown.map((row) => (
                  <tr key={row.category || '__empty'}>
                    <td>{formatCategoryLabel(row.category)}</td>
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
          <p className="st-panel-empty">
            {t('analytics.table.empty')}
          </p>
        )}
      </section>
        </>
      )}
    </>
  );
}
