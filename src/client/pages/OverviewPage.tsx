import * as React from 'react';
import { api, type DashboardDto, type SubscriptionDto } from '@/client/api/client';
import {
  escapeHtml,
  formatCategoryLabel,
  formatCycle,
  formatDaysRemaining,
  formatMoney,
  formatPolicyLabel,
  formatStatusLabel,
} from '@/client/lib/format';
import { getErrorMessage } from '@/client/lib/errors';
import { useT } from '@/client/i18n';
import type { SubscriptionStatus } from '@/domain/types';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { DataTable, type DataTableColumn, type DataTableHandle } from '@/components/fabricui/data-table';
import { InputGroup, InputGroupInput } from '@/components/fabricui/input';
import { Select } from '@/components/fabricui/select';
import { Loadable, Skeleton } from '@/components/fabricui/skeleton';
import { Segmented } from '@/components/fabricui/tabs';
import { toast } from '@/components/fabricui/toast';

export interface OverviewPageProps {
  dashboard: DashboardDto | null;
  subscriptions: SubscriptionDto[];
  loading: boolean;
  onCreateNew: () => void;
  onOpenSubscription: (id: string) => void;
  onRefresh: () => Promise<void>;
}

const PLUS_PATH = 'M12 5v14M5 12h14';
const REFRESH_PATH = 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6';

export function OverviewPage({
  dashboard,
  subscriptions,
  loading,
  onCreateNew,
  onOpenSubscription,
  onRefresh,
}: OverviewPageProps) {
  const t = useT();
  const tableRef = React.useRef<DataTableHandle>(null);
  const [statusFilter, setStatusFilter] = React.useState<'all' | SubscriptionStatus>('all');
  const [categoryFilter, setCategoryFilter] = React.useState<string>('all');
  const [searchQuery, setSearchQuery] = React.useState('');
  const [renewingId, setRenewingId] = React.useState<string | null>(null);

  const categoryOptions = React.useMemo(() => {
    const cats = Array.from(
      new Set(subscriptions.map((s) => s.category.trim()).filter(Boolean)),
    ).sort((a, b) =>
      formatCategoryLabel(a).localeCompare(
        formatCategoryLabel(b),
        /[\u4e00-\u9fff]/.test(formatCategoryLabel(a)) ? 'zh-CN' : 'en-US',
      ),
    );
    return [
      { value: 'all', label: t('overview.filter.allCategories') },
      ...cats.map((c) => ({ value: c, label: formatCategoryLabel(c) })),
    ];
  }, [subscriptions, t]);

  // Urgency-sorted rows (active first, then ascending daysRemaining)
  const filteredRows = React.useMemo(() => {
    const rows = subscriptions.filter((sub) => {
      if (statusFilter !== 'all' && sub.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && sub.category.trim() !== categoryFilter) return false;
      return true;
    });

    const rank = (s: SubscriptionStatus) => (s === 'active' ? 0 : s === 'paused' ? 1 : 2);
    return [...rows].sort((a, b) => {
      const r = rank(a.status) - rank(b.status);
      if (r !== 0) return r;
      return a.daysRemaining - b.daysRemaining;
    });
  }, [subscriptions, statusFilter, categoryFilter]);

  React.useEffect(() => {
    tableRef.current?.search(searchQuery);
  }, [searchQuery]);

  // Never leave the category filter pointing at a category that no longer exists.
  React.useEffect(() => {
    if (
      categoryFilter !== 'all' &&
      !subscriptions.some((s) => s.category.trim() === categoryFilter)
    ) {
      setCategoryFilter('all');
    }
  }, [subscriptions, categoryFilter]);

  const handleQuickRenew = React.useCallback(
    async (id: string) => {
      setRenewingId(id);
      try {
        const res = await api.renewSubscription(id, {});
        toast.success(t('overview.toast.renewed'), {
          description: t('overview.toast.renewedDesc', {
            name: res.subscription.name,
            date: res.subscription.nextBillingDate,
          }),
        });
        await onRefresh();
      } catch (err) {
        toast.error(t('overview.toast.renewFailed'), {
          description: getErrorMessage(err, 'overview.toast.unableRenew'),
        });
      } finally {
        setRenewingId(null);
      }
    },
    [onRefresh, t],
  );

  const columns = React.useMemo<DataTableColumn<SubscriptionDto>[]>(
    () => [
      {
        key: 'name',
        label: t('overview.table.subscription'),
        width: '31%',
        sort: (r) => r.name,
        html: (r) => {
          const cat = escapeHtml(formatCategoryLabel(r.category));
          const policy = escapeHtml(formatPolicyLabel(r.renewalPolicy));
          return (
            `<button type="button" class="st-dt-link" data-action="open" data-id="${escapeHtml(r.id)}" aria-label="${escapeHtml(t('overview.table.openHint', { name: r.name }))}">` +
            `${escapeHtml(r.name)}` +
            `</button>` +
            `<span class="st-dt-sub">${cat} · ${policy}</span>`
          );
        },
      },
      {
        key: 'cycle',
        label: t('overview.table.cycle'),
        width: '16%',
        sort: (r) => `${r.intervalUnit}-${String(r.intervalValue).padStart(4, '0')}`,
        html: (r) =>
          `<span>${escapeHtml(formatCycle(r.intervalValue, r.intervalUnit, r.calendarType))}</span>` +
          `<span class="st-dt-sub tabular">${escapeHtml(r.nextBillingDate)}</span>`,
      },
      {
        key: 'urgency',
        label: t('overview.table.urgency'),
        width: '19%',
        sort: (r) => (r.status === 'active' ? r.daysRemaining : 99999),
        skeleton: 'badge',
        html: (r) => {
          if (r.status !== 'active') {
            return `<span class="fui fui-badge badge">${escapeHtml(formatStatusLabel(r.status))}</span>`;
          }
          const isOverdue = r.daysRemaining < 0;
          const isSoon = r.daysRemaining >= 0 && r.daysRemaining <= 7;
          const variantClass = isOverdue ? 'badge--danger' : isSoon ? 'badge--solid' : '';
          const label = formatDaysRemaining(r.daysRemaining);
          const rem = r.nextReminderDate
            ? `<span class="st-dt-sub tabular">${escapeHtml(t('overview.table.alert', { date: r.nextReminderDate }))}</span>`
            : '';
          return `<span class="fui fui-badge badge badge--dot ${variantClass}">${escapeHtml(label)}</span>${rem}`;
        },
      },
      {
        key: 'amount',
        label: t('overview.table.amount'),
        width: '15%',
        align: 'end',
        sort: (r) => r.amount ?? -1,
        html: (r) =>
          `<span class="tabular" style="font-weight:500">${escapeHtml(formatMoney(r.amount, r.currency))}</span>` +
          `<span class="st-dt-sub tabular">${escapeHtml(r.currency)}</span>`,
      },
      {
        key: 'actions',
        width: '150px',
        align: 'end',
        skeleton: 'none',
        html: (r) => {
          const canRenew = r.status === 'active';
          const busy = renewingId === r.id;
          return (
            `<span class="st-row-actions">` +
            `<button type="button" class="st-dt-btn" data-action="renew" data-id="${escapeHtml(r.id)}" ${!canRenew || busy ? 'disabled' : ''}>${busy ? escapeHtml(t('overview.table.renewing')) : escapeHtml(t('overview.table.renew'))}</button>` +
            `<button type="button" class="st-dt-btn st-dt-btn--ghost" data-action="open" data-id="${escapeHtml(r.id)}">${escapeHtml(t('overview.table.edit'))}</button>` +
            `</span>`
          );
        },
      },
    ],
    [renewingId, t],
  );

  const handleTableRender = React.useCallback(
    (tbody: HTMLTableSectionElement) => {
      tbody.onclick = (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        const btn = target.closest<HTMLElement>('[data-action]');
        if (btn) {
          const action = btn.dataset.action;
          if (action === 'clear-filters') {
            e.stopPropagation();
            setStatusFilter('all');
            setCategoryFilter('all');
            setSearchQuery('');
            return;
          }
          const id = btn.dataset.id;
          if (!id) return;
          e.stopPropagation();
          if (action === 'renew') {
            void handleQuickRenew(id);
          } else if (action === 'open') {
            onOpenSubscription(id);
          }
          return;
        }
        // Clicking anywhere else in the row opens the detail dialog
        const rowBtn = target.closest('tr')?.querySelector<HTMLElement>('[data-action="open"]');
        if (rowBtn?.dataset.id) {
          onOpenSubscription(rowBtn.dataset.id);
        }
      };
    },
    [handleQuickRenew, onOpenSubscription],
  );

  const defaultCur = dashboard?.defaultCurrency ?? 'CNY';
  const counts = dashboard?.counts;

  return (
    <>
      <div className="st-page-head">
        <div className="st-page-head__main">
          <div className="st-page-head__eyebrow">
            <span className="st-page-head__dot" aria-hidden="true" />
            {t('nav.overview')}
          </div>
          <h1 className="st-page-head__title">{t('overview.title')}</h1>
          <p className="st-page-head__sub">
            {dashboard
              ? t('overview.subtitle', {
                  active: counts?.active ?? 0,
                  overdue: counts?.overdue ?? 0,
                  currency: defaultCur,
                  timezone: dashboard.timezone,
                })
              : t('overview.loadingSubtitle')}
          </p>
        </div>
        <div className="st-page-head__actions">
          <Button
            variant="ghost"
            size="md"
            onClick={() => void onRefresh()}
            disabled={loading}
          >
            <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
              <path d={REFRESH_PATH} />
            </svg>
            {loading ? t('common.refreshing') : t('common.refresh')}
          </Button>
          <Button
            variant="primary"
            size="lg"
            onClick={onCreateNew}
            data-testid="new-subscription-btn"
          >
            <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
              <path d={PLUS_PATH} />
            </svg>
            {t('actions.newSubscription')}
          </Button>
        </div>
      </div>

      {/* Top 4 KPI Summary Strip */}
      <Loadable
        loading={loading && !dashboard}
        skeleton={
          <div className="st-kpi-grid">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="st-kpi">
                <Skeleton shape="line" width="55%" />
                <Skeleton shape="block" height={28} width="70%" />
                <Skeleton shape="line" width="40%" />
              </div>
            ))}
          </div>
        }
      >
        <div className="st-kpi-grid">
          <div className="st-kpi">
            <div className="st-kpi__label">
              <span>{t('overview.kpi.upcoming')}</span>
              {dashboard && dashboard.counts.overdue > 0 && (
                <Badge variant="danger" size="sm" dot>
                  {t('overview.kpi.overdueBadge', { count: dashboard.counts.overdue })}
                </Badge>
              )}
            </div>
            <div className="st-kpi__value">
              {dashboard ? dashboard.counts.dueWithin7Days : 0}
            </div>
            <div className="st-kpi__meta">
              {dashboard
                ? t('overview.kpi.due30', { count: dashboard.counts.dueWithin30Days })
                : '—'}
            </div>
          </div>

          <div className="st-kpi">
            <div className="st-kpi__label">
              <span>{t('overview.kpi.mrr')}</span>
              <Badge size="sm">{defaultCur}</Badge>
            </div>
            <div className="st-kpi__value">
              {formatMoney(dashboard?.mrrNormalized ?? 0, defaultCur)}
            </div>
            <div className="st-kpi__meta">
              {dashboard
                ? t('overview.kpi.activeRecurring', { count: dashboard.counts.active })
                : '—'}
            </div>
          </div>

          <div className="st-kpi">
            <div className="st-kpi__label">
              <span>{t('overview.kpi.arr')}</span>
              <Badge size="sm">{t('overview.kpi.arrBadge')}</Badge>
            </div>
            <div className="st-kpi__value">
              {formatMoney(dashboard?.arrNormalized ?? 0, defaultCur)}
            </div>
            <div className="st-kpi__meta">{t('overview.kpi.arrMeta')}</div>
          </div>

          <div className="st-kpi">
            <div className="st-kpi__label">
              <span>{t('overview.kpi.actualMonth')}</span>
              <Badge size="sm">{t('overview.kpi.ledgerBadge')}</Badge>
            </div>
            <div className="st-kpi__value">
              {formatMoney(dashboard?.actualSpentThisMonth ?? 0, defaultCur)}
            </div>
            <div className="st-kpi__meta">
              {dashboard
                ? t('overview.kpi.actualYear', {
                    amount: formatMoney(dashboard.actualSpentThisYear, defaultCur),
                  })
                : '—'}
            </div>
          </div>
        </div>
      </Loadable>

      {/* Subscriptions Table */}
      <section aria-label={t('overview.listLabel')} data-testid="subscriptions-section">
        <DataTable<SubscriptionDto>
          ref={tableRef}
          rows={filteredRows}
          columns={columns}
          rowId={(r) => r.id}
          pageSize={10}
          search={(row, q) => {
            const needle = q.trim().toLowerCase();
            if (!needle) return true;
            return (
              row.name.toLowerCase().includes(needle) ||
              row.category.toLowerCase().includes(needle) ||
              formatCategoryLabel(row.category).toLowerCase().includes(needle) ||
              row.notes.toLowerCase().includes(needle) ||
              row.currency.toLowerCase().includes(needle)
            );
          }}
          empty={(q) => {
            const hasFilters = statusFilter !== 'all' || categoryFilter !== 'all';
            if (!q && !hasFilters) {
              return {
                title: t('overview.empty.title'),
                sub: t('overview.empty.sub'),
              };
            }
            return {
              title: q
                ? t('overview.empty.noMatchTitle', { query: escapeHtml(q) })
                : t('overview.empty.filteredTitle'),
              sub: q ? t('overview.empty.noMatchSub') : t('overview.empty.filteredSub'),
              action: `<button type="button" class="st-dt-btn" data-action="clear-filters">${escapeHtml(t('overview.empty.clearFilters'))}</button>`,
            };
          }}
          onRender={handleTableRender}
          toolbar={
            <div className="st-toolbar" style={{ width: '100%' }}>
              <div className="st-toolbar__left">
                <Segmented
                  aria-label={t('overview.table.subscription')}
                  options={[
                    {
                      value: 'all',
                      label: t('overview.filter.all', { count: subscriptions.length }),
                    },
                    {
                      value: 'active',
                      label: t('overview.filter.active', {
                        count: subscriptions.filter((s) => s.status === 'active').length,
                      }),
                    },
                    {
                      value: 'paused',
                      label: t('overview.filter.paused', {
                        count: subscriptions.filter((s) => s.status === 'paused').length,
                      }),
                    },
                    {
                      value: 'canceled',
                      label: t('overview.filter.canceled', {
                        count: subscriptions.filter((s) => s.status === 'canceled').length,
                      }),
                    },
                  ]}
                  value={statusFilter}
                  onValueChange={(v) => setStatusFilter(v as 'all' | SubscriptionStatus)}
                />
              </div>

              <div className="st-toolbar__right">
                <div className="st-toolbar__select">
                  <Select
                    label={t('overview.filter.categoryLabel')}
                    options={categoryOptions}
                    value={categoryFilter}
                    onValueChange={setCategoryFilter}
                  />
                </div>
                <InputGroup className="st-search-box">
                  <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M17 17L21 21" />
                    <path d="M19 11C19 6.58172 15.4183 3 11 3C6.58172 3 3 6.58172 3 11C3 15.4183 6.58172 19 11 19C15.4183 19 19 15.4183 19 11Z" />
                  </svg>
                  <InputGroupInput
                    type="search"
                    placeholder={t('overview.search.placeholder')}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    aria-label={t('overview.search.label')}
                  />
                </InputGroup>
              </div>
            </div>
          }
        />
      </section>
    </>
  );
}
