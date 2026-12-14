import * as React from 'react';
import { api, ApiError, type DashboardDto, type SubscriptionDto } from '@/client/api/client';
import {
  escapeHtml,
  formatCycle,
  formatDaysRemaining,
  formatMoney,
  formatPolicyLabel,
  formatStatusLabel,
} from '@/client/lib/format';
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

export function OverviewPage({
  dashboard,
  subscriptions,
  loading,
  onCreateNew,
  onOpenSubscription,
  onRefresh,
}: OverviewPageProps) {
  const tableRef = React.useRef<DataTableHandle>(null);
  const [statusFilter, setStatusFilter] = React.useState<'all' | SubscriptionStatus>('all');
  const [categoryFilter, setCategoryFilter] = React.useState<string>('all');
  const [searchQuery, setSearchQuery] = React.useState('');
  const [renewingId, setRenewingId] = React.useState<string | null>(null);

  const categoryOptions = React.useMemo(() => {
    const cats = Array.from(
      new Set(subscriptions.map((s) => s.category.trim()).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b));
    return [
      { value: 'all', label: 'All categories' },
      ...cats.map((c) => ({ value: c, label: c })),
    ];
  }, [subscriptions]);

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

  const handleQuickRenew = React.useCallback(
    async (id: string) => {
      setRenewingId(id);
      try {
        const res = await api.renewSubscription(id, {});
        toast.success('Subscription renewed', {
          description: `${res.subscription.name} → next due ${res.subscription.nextBillingDate}`,
        });
        await onRefresh();
      } catch (err) {
        toast.error('Renew failed', {
          description: err instanceof ApiError ? err.message : 'Unable to renew subscription',
        });
      } finally {
        setRenewingId(null);
      }
    },
    [onRefresh],
  );

  const columns = React.useMemo<DataTableColumn<SubscriptionDto>[]>(
    () => [
      {
        key: 'name',
        label: 'Subscription',
        width: '30%',
        sort: (r) => r.name,
        html: (r) => {
          const cat = r.category ? escapeHtml(r.category) : 'Uncategorized';
          return (
            `<button type="button" class="st-dt-link" data-action="open" data-id="${escapeHtml(r.id)}">` +
            `${escapeHtml(r.name)}` +
            `</button>` +
            `<span class="st-dt-sub">${cat} · ${escapeHtml(formatPolicyLabel(r.renewalPolicy))}</span>`
          );
        },
      },
      {
        key: 'cycle',
        label: 'Cycle',
        width: '16%',
        sort: (r) => `${r.intervalUnit}-${String(r.intervalValue).padStart(4, '0')}`,
        html: (r) =>
          `<span>${escapeHtml(formatCycle(r.intervalValue, r.intervalUnit, r.calendarType))}</span>` +
          `<span class="st-dt-sub tabular">${escapeHtml(r.nextBillingDate)}</span>`,
      },
      {
        key: 'urgency',
        label: 'Urgency',
        width: '18%',
        sort: (r) => (r.status === 'active' ? r.daysRemaining : 99999),
        skeleton: 'badge',
        html: (r) => {
          if (r.status !== 'active') {
            return `<span class="fui fui-badge badge">${escapeHtml(formatStatusLabel(r.status))}</span>`;
          }
          const isOverdue = r.daysRemaining < 0;
          const isSoon = r.daysRemaining >= 0 && r.daysRemaining <= 7;
          const variantClass = isOverdue
            ? 'badge--danger'
            : isSoon
              ? 'badge--solid'
              : '';
          const txt = formatDaysRemaining(r.daysRemaining);
          const rem = r.nextReminderDate ? `<span class="st-dt-sub tabular">Alert ${escapeHtml(r.nextReminderDate)}</span>` : '';
          return `<span class="fui fui-badge badge badge--dot ${variantClass}">${escapeHtml(txt)}</span>${rem}`;
        },
      },
      {
        key: 'amount',
        label: 'Amount',
        width: '16%',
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
            `<button type="button" class="st-dt-btn" data-action="renew" data-id="${escapeHtml(r.id)}" ${!canRenew || busy ? 'disabled' : ''}>${busy ? '…' : 'Renew'}</button>` +
            `<button type="button" class="st-dt-btn st-dt-btn--ghost" data-action="open" data-id="${escapeHtml(r.id)}">Edit</button>` +
            `</span>`
          );
        },
      },
    ],
    [renewingId],
  );

  const handleTableRender = React.useCallback(
    (tbody: HTMLTableSectionElement) => {
      tbody.onclick = (e: MouseEvent) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;
        const btn = target.closest<HTMLElement>('[data-action]');
        if (btn) {
          const action = btn.dataset.action;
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
        // Clicking anywhere else in the row opens detail sheet
        const rowBtn = target.closest('tr')?.querySelector<HTMLElement>('[data-action="open"]');
        if (rowBtn?.dataset.id) {
          onOpenSubscription(rowBtn.dataset.id);
        }
      };
    },
    [handleQuickRenew, onOpenSubscription],
  );

  const defaultCur = dashboard?.defaultCurrency ?? 'CNY';

  return (
    <>
      <div className="st-page-head">
        <div>
          <h1 className="st-page-head__title">Overview & Subscriptions</h1>
          <p className="st-page-head__sub">
            {dashboard
              ? `${dashboard.counts.active} active · ${dashboard.counts.overdue} overdue · Base currency ${defaultCur} (${dashboard.timezone})`
              : 'Loading subscription portfolio…'}
          </p>
        </div>
        <div className="st-page-head__actions">
          <Button variant="ghost" size="md" onClick={() => void onRefresh()}>
            Refresh
          </Button>
          <Button variant="primary" size="md" onClick={onCreateNew}>
            New subscription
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
              <span>Upcoming (7d)</span>
              {dashboard && dashboard.counts.overdue > 0 && (
                <Badge variant="danger" size="sm" dot>
                  {dashboard.counts.overdue} overdue
                </Badge>
              )}
            </div>
            <div className="st-kpi__value">
              {dashboard ? dashboard.counts.dueWithin7Days : 0}
            </div>
            <div className="st-kpi__meta">
              {dashboard ? `${dashboard.counts.dueWithin30Days} due within 30 days` : '—'}
            </div>
          </div>

          <div className="st-kpi">
            <div className="st-kpi__label">
              <span>MRR (normalized)</span>
              <Badge size="sm">{defaultCur}</Badge>
            </div>
            <div className="st-kpi__value">
              {formatMoney(dashboard?.mrrNormalized ?? 0, defaultCur)}
            </div>
            <div className="st-kpi__meta">
              {dashboard ? `${dashboard.counts.active} active recurring` : '—'}
            </div>
          </div>

          <div className="st-kpi">
            <div className="st-kpi__label">
              <span>ARR (normalized)</span>
              <Badge size="sm">12× MRR</Badge>
            </div>
            <div className="st-kpi__value">
              {formatMoney(dashboard?.arrNormalized ?? 0, defaultCur)}
            </div>
            <div className="st-kpi__meta">Annualized run-rate commitment</div>
          </div>

          <div className="st-kpi">
            <div className="st-kpi__label">
              <span>Actual spent (month)</span>
              <Badge size="sm">Ledger</Badge>
            </div>
            <div className="st-kpi__value">
              {formatMoney(dashboard?.actualSpentThisMonth ?? 0, defaultCur)}
            </div>
            <div className="st-kpi__meta">
              {dashboard
                ? `${formatMoney(dashboard.actualSpentThisYear, defaultCur)} spent this year`
                : '—'}
            </div>
          </div>
        </div>
      </Loadable>

      {/* Subscriptions Table */}
      <section aria-label="Subscriptions">
        <DataTable<SubscriptionDto>
          ref={tableRef}
          rows={filteredRows}
          columns={columns}
          rowId={(r) => r.id}
          pageSize={10}
          search={(row, q) => {
            const needle = q.toLowerCase();
            return (
              row.name.toLowerCase().includes(needle) ||
              row.category.toLowerCase().includes(needle) ||
              row.notes.toLowerCase().includes(needle) ||
              row.currency.toLowerCase().includes(needle)
            );
          }}
          empty={(q) => ({
            title: q ? `No subscriptions match "${q}"` : 'No subscriptions yet',
            sub: q
              ? 'Try clearing your search or switching status filters.'
              : 'Click "New subscription" or press ⌘K to add your first subscription.',
          })}
          onRender={handleTableRender}
          toolbar={
            <div className="st-toolbar" style={{ width: '100%' }}>
              <div className="st-toolbar__left">
                <Segmented
                  options={[
                    { value: 'all', label: `All (${subscriptions.length})` },
                    {
                      value: 'active',
                      label: `Active (${subscriptions.filter((s) => s.status === 'active').length})`,
                    },
                    {
                      value: 'paused',
                      label: `Paused (${subscriptions.filter((s) => s.status === 'paused').length})`,
                    },
                    {
                      value: 'canceled',
                      label: `Canceled (${subscriptions.filter((s) => s.status === 'canceled').length})`,
                    },
                  ]}
                  value={statusFilter}
                  onValueChange={(v) => setStatusFilter(v as 'all' | SubscriptionStatus)}
                />
              </div>

              <div className="st-toolbar__right">
                <div style={{ width: 180, flex: '0 0 auto' }}>
                  <Select
                    label="Filter category"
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
                    placeholder="Search subscriptions…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    aria-label="Search subscriptions"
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
