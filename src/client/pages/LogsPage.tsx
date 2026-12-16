import * as React from 'react';
import {
  api,
  type DeliveryLogDto,
  type SchedulerRunDto,
  type SubscriptionDto,
} from '@/client/api/client';
import Inbox from 'kubai-icons-react/line/icons/inbox';
import RotateCw from 'kubai-icons-react/line/icons/rotate-cw';
import Timer from 'kubai-icons-react/line/icons/timer';
import { KubaiLine } from '@/client/components/AppIcons';
import { ChannelIcon } from '@/client/components/ChannelIcon';
import { t as translate, useT } from '@/client/i18n';
import { formatChannelLabel } from '@/client/lib/channel-labels';
import { getErrorMessage } from '@/client/lib/errors';
import { formatIsoShort } from '@/client/lib/format';
import { formatDeliveryRule, groupSchedulerRuns } from '@/client/lib/logs';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { Skeleton } from '@/components/fabricui/skeleton';
import { Tabs } from '@/components/fabricui/tabs';
import { toast } from '@/components/fabricui/toast';

export interface LogsPageProps {
  subscriptions: SubscriptionDto[];
  timezone?: string;
}

export function LogsPage({ subscriptions, timezone }: LogsPageProps) {
  const t = useT();
  const [activeTab, setActiveTab] = React.useState<'deliveries' | 'scheduler'>('deliveries');
  const [deliveryFilter, setDeliveryFilter] = React.useState<'all' | 'failed'>('all');

  const [deliveries, setDeliveries] = React.useState<DeliveryLogDto[]>([]);
  const [delNextBefore, setDelNextBefore] = React.useState<string | null>(null);
  const [delHasMore, setDelHasMore] = React.useState(false);
  const [delLoading, setDelLoading] = React.useState(false);
  const [delError, setDelError] = React.useState<string | null>(null);

  const [runs, setRuns] = React.useState<SchedulerRunDto[]>([]);
  const [runNextBefore, setRunNextBefore] = React.useState<string | null>(null);
  const [runHasMore, setRunHasMore] = React.useState(false);
  const [runLoading, setRunLoading] = React.useState(false);
  const [runError, setRunError] = React.useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = React.useState<ReadonlySet<string>>(() => new Set());

  const delVersionRef = React.useRef(0);
  const runVersionRef = React.useRef(0);

  const subNameById = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const s of subscriptions) {
      map.set(s.id, s.name);
    }
    return map;
  }, [subscriptions]);

  // Stable callbacks: translate at call time so a language switch does not
  // reset pagination or refetch the logs.
  const loadDeliveries = React.useCallback(async (before?: string) => {
    const version = ++delVersionRef.current;
    setDelLoading(true);
    setDelError(null);
    try {
      const res = await api.listDeliveryLogs({ limit: 25, before });
      if (version !== delVersionRef.current) return;
      setDeliveries((prev) => (before ? [...prev, ...res.items] : res.items));
      setDelNextBefore(res.nextBefore);
      setDelHasMore(res.hasMore);
    } catch (err) {
      if (version !== delVersionRef.current) return;
      const msg = getErrorMessage(err, 'logs.toast.unableLoadDeliveries');
      setDelError(msg);
      toast.error(translate('logs.toast.deliveriesLoadFailed'), {
        description: msg,
      });
    } finally {
      if (version === delVersionRef.current) setDelLoading(false);
    }
  }, []);

  const loadRuns = React.useCallback(async (before?: string) => {
    const version = ++runVersionRef.current;
    setRunLoading(true);
    setRunError(null);
    try {
      const res = await api.listSchedulerRuns({ limit: 25, before });
      if (version !== runVersionRef.current) return;
      setRuns((prev) => (before ? [...prev, ...res.items] : res.items));
      setRunNextBefore(res.nextBefore);
      setRunHasMore(res.hasMore);
    } catch (err) {
      if (version !== runVersionRef.current) return;
      const msg = getErrorMessage(err, 'logs.toast.unableLoadRuns');
      setRunError(msg);
      toast.error(translate('logs.toast.runsLoadFailed'), {
        description: msg,
      });
    } finally {
      if (version === runVersionRef.current) setRunLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadDeliveries();
    void loadRuns();
  }, [loadDeliveries, loadRuns]);

  const activeLoading = activeTab === 'deliveries' ? delLoading : runLoading;

  const refreshActive = () => {
    if (activeTab === 'deliveries') {
      void loadDeliveries();
    } else {
      void loadRuns();
    }
  };

  const toggleGroup = (id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const deliveryStatusLabel = (status: string) => {
    if (status === 'sent' || status === 'ok') return t('logs.status.delivered');
    if (status === 'failed') return t('logs.status.failed');
    return status;
  };

  const runStatusLabel = (status: string) => {
    if (status === 'ok' || status === 'completed') return t('logs.runs.statusOk');
    if (status === 'error') return t('logs.runs.statusError');
    return status;
  };

  const failedDeliveriesCount = React.useMemo(
    () => deliveries.filter((d) => d.status === 'failed').length,
    [deliveries],
  );

  React.useEffect(() => {
    if (failedDeliveriesCount === 0 && deliveryFilter === 'failed') {
      setDeliveryFilter('all');
    }
  }, [failedDeliveriesCount, deliveryFilter]);

  const visibleDeliveries = React.useMemo(
    () => (deliveryFilter === 'failed' ? deliveries.filter((d) => d.status === 'failed') : deliveries),
    [deliveries, deliveryFilter],
  );

  const groupedRuns = React.useMemo(() => groupSchedulerRuns(runs), [runs]);
  const primaryTimezone = runs[0]?.timezone || timezone || 'Asia/Shanghai';

  const renderSchedulerRunRow = (r: SchedulerRunDto, nested = false) => {
    const isOk = r.status === 'ok' || r.status === 'completed';
    const hasActivity = r.sentCount > 0 || r.autoRenewedCount > 0 || r.matchedCount > 0;
    const isStrongOk = isOk && (r.sentCount > 0 || r.autoRenewedCount > 0);
    const showZoneDiff = Boolean(r.timezone && r.timezone !== primaryTimezone);

    const outcomeParts: Array<{ text: string; strong?: boolean }> = [];
    if (hasActivity) {
      if (r.sentCount > 0) outcomeParts.push({ text: t('logs.runs.sentCount', { count: r.sentCount }), strong: true });
      if (r.autoRenewedCount > 0) {
        outcomeParts.push({ text: t('logs.runs.autoRenewedCount', { count: r.autoRenewedCount }), strong: true });
      }
      if (r.matchedCount > 0 && r.sentCount === 0 && r.dedupedCount > 0) {
        outcomeParts.push({ text: t('logs.runs.dedupedCount', { count: r.dedupedCount }) });
      } else if (r.matchedCount > 0 && r.sentCount === 0) {
        outcomeParts.push({ text: t('logs.runs.matchedCount', { count: r.matchedCount }) });
      }
      if (r.checkedCount > 0) {
        outcomeParts.push({ text: t('logs.runs.checkedCount', { count: r.checkedCount }) });
      }
    }

    return (
      <tr key={r.id} className={nested ? 'st-log-row--nested' : undefined}>
        <td className="tabular st-log-cell--time">
          <div>{formatIsoShort(r.startedAt, r.timezone || timezone)}</div>
          {showZoneDiff && <div className="st-log-secondary">{r.timezone}</div>}
        </td>
        <td>
          {hasActivity ? (
            <div className="st-log-outcome">
              {outcomeParts.map((part, idx) => (
                <React.Fragment key={`${part.text}-${idx}`}>
                  {idx > 0 && <span className="st-log-sep" aria-hidden="true">·</span>}
                  <span className={part.strong ? 'st-log-metric' : 'st-log-secondary'}>{part.text}</span>
                </React.Fragment>
              ))}
            </div>
          ) : (
            <span className="st-log-secondary">
              {r.checkedCount > 0
                ? t('logs.runs.noTriggers', { count: r.checkedCount })
                : t('logs.runs.noActiveSubs')}
            </span>
          )}
          {r.reason && (
            <div className={isOk ? 'st-log-reason' : 'st-log-reason st-log-reason--error'}>
              {r.reason}
            </div>
          )}
        </td>
        <td>
          <span className={r.inWindow ? 'st-log-window st-log-window--active' : 'st-log-window'}>
            {r.inWindow ? t('logs.runs.inWindow') : t('logs.runs.offHour')}
          </span>
        </td>
        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
          {!isOk ? (
            <Badge variant="danger" size="sm" dot>
              {runStatusLabel(r.status)}
            </Badge>
          ) : isStrongOk ? (
            <Badge variant="success" size="sm" dot>
              {runStatusLabel(r.status)}
            </Badge>
          ) : (
            <span className="st-log-quiet-status">
              <span className="st-log-quiet-dot" aria-hidden="true" />
              {runStatusLabel(r.status)}
            </span>
          )}
        </td>
      </tr>
    );
  };

  const deliveriesContent = (
    <div className="st-form-stack" style={{ padding: '4px 0' }}>
      {delLoading && deliveries.length === 0 ? (
        <div className="st-form-stack">
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={36} />
        </div>
      ) : delError && deliveries.length === 0 ? (
        <div className="st-log-error">
          <div className="st-form-error" role="alert">{delError}</div>
          <div>
            <Button variant="ghost" size="sm" onClick={() => void loadDeliveries()}>
              {t('session.retry')}
            </Button>
          </div>
        </div>
      ) : deliveries.length === 0 ? (
        <p className="st-log-empty">
          <KubaiLine icon={Inbox} size={28} variant="line-duo" trigger="hover" />
          {t('logs.deliveries.empty')}
        </p>
      ) : (
        <>
          {failedDeliveriesCount > 0 && (
            <div className="st-log-bar">
              <div className="st-chip-row" role="group" aria-label={t('logs.deliveries.status')}>
                <button
                  type="button"
                  className="st-chip"
                  aria-pressed={deliveryFilter === 'all'}
                  onClick={() => setDeliveryFilter('all')}
                >
                  {t('logs.filter.all')}
                </button>
                <button
                  type="button"
                  className="st-chip"
                  aria-pressed={deliveryFilter === 'failed'}
                  onClick={() => setDeliveryFilter('failed')}
                >
                  {t('logs.filter.failed', { count: failedDeliveriesCount })}
                </button>
              </div>
            </div>
          )}

          {visibleDeliveries.length === 0 ? (
            <p className="st-log-empty">{t('logs.deliveries.emptyFiltered')}</p>
          ) : (
            <div className="st-log-table-wrap">
              <table className="st-log-table st-log-table--deliveries">
                <thead>
                  <tr>
                    <th>{t('logs.deliveries.time')}</th>
                    <th>{t('logs.deliveries.targetRule')}</th>
                    <th>{t('logs.deliveries.channel')}</th>
                    <th>{t('logs.deliveries.statusDetail')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleDeliveries.map((d) => {
                    const subName = d.subscriptionId
                      ? subNameById.get(d.subscriptionId) ?? d.subscriptionId.slice(0, 8)
                      : t('logs.system');
                    const ok = d.status === 'sent' || d.status === 'ok';
                    const detailText = d.errorMessage || d.responseExcerpt;
                    return (
                      <tr key={d.id}>
                        <td className="tabular st-log-cell--time">
                          {formatIsoShort(d.createdAt, timezone)}
                        </td>
                        <td>
                          <div className="st-log-primary">{subName}</div>
                          <div className="st-log-secondary">{formatDeliveryRule(d.ruleKey, t)}</div>
                        </td>
                        <td>
                          <span className="st-log-channel">
                            <ChannelIcon id={d.channelId} size={15} />
                            <span>{formatChannelLabel(d.channelId, d.channelId)}</span>
                          </span>
                        </td>
                        <td>
                          <div className="st-log-status-cell">
                            <Badge variant={ok ? 'success' : 'danger'} size="sm" dot>
                              {deliveryStatusLabel(d.status)}
                            </Badge>
                            {detailText && (
                              <span
                                className={
                                  ok ? 'st-log-detail' : 'st-log-detail st-log-detail--error'
                                }
                              >
                                {detailText}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {delHasMore && delNextBefore && (
        <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 8 }}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void loadDeliveries(delNextBefore)}
            disabled={delLoading}
          >
            {delLoading ? t('common.loading') : t('logs.deliveries.loadOlder')}
          </Button>
        </div>
      )}
    </div>
  );

  const runsContent = (
    <div className="st-form-stack" style={{ padding: '4px 0' }}>
      {runLoading && runs.length === 0 ? (
        <div className="st-form-stack">
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={36} />
        </div>
      ) : runError && runs.length === 0 ? (
        <div className="st-log-error">
          <div className="st-form-error" role="alert">{runError}</div>
          <div>
            <Button variant="ghost" size="sm" onClick={() => void loadRuns()}>
              {t('session.retry')}
            </Button>
          </div>
        </div>
      ) : runs.length === 0 ? (
        <p className="st-log-empty">
          <KubaiLine icon={Timer} size={28} variant="line-duo" trigger="hover" />
          {t('logs.runs.empty')}
        </p>
      ) : (
        <>
          <div className="st-log-bar st-log-bar--meta">
            <span className="st-log-secondary">
              {t('logs.runs.timezoneNote', { tz: primaryTimezone })}
            </span>
          </div>
          <div className="st-log-table-wrap">
            <table className="st-log-table st-log-table--runs">
              <thead>
                <tr>
                  <th>{t('logs.runs.time')}</th>
                  <th>{t('logs.runs.outcome')}</th>
                  <th>{t('logs.runs.window')}</th>
                  <th style={{ textAlign: 'right' }}>{t('logs.runs.status')}</th>
                </tr>
              </thead>
              <tbody>
                {groupedRuns.map((entry) => {
                  if (entry.kind === 'run') {
                    return renderSchedulerRunRow(entry.run);
                  }
                  const expanded = expandedGroups.has(entry.id);
                  const newest = entry.runs[0];
                  const oldest = entry.runs[entry.runs.length - 1];
                  const newestLabel = formatIsoShort(newest.startedAt, newest.timezone || timezone);
                  const oldestLabel = formatIsoShort(oldest.startedAt, oldest.timezone || timezone);

                  return (
                    <React.Fragment key={entry.id}>
                      <tr className={expanded ? 'st-log-row--group-open' : 'st-log-row--collapsed'}>
                        <td className="tabular st-log-cell--time">
                          <div className="st-log-secondary">{newestLabel}</div>
                          <div className="st-log-secondary">– {oldestLabel}</div>
                        </td>
                        <td colSpan={2}>
                          <span className="st-log-secondary">
                            {t('logs.runs.idleGroupSummary', { count: entry.runs.length })}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            className="st-log-expand-btn"
                            aria-expanded={expanded}
                            onClick={() => toggleGroup(entry.id)}
                          >
                            {expanded ? t('logs.runs.collapseGroup') : t('logs.runs.expandGroup')}
                          </button>
                        </td>
                      </tr>
                      {expanded && entry.runs.map((r) => renderSchedulerRunRow(r, true))}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {runHasMore && runNextBefore && (
        <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 8 }}>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void loadRuns(runNextBefore)}
            disabled={runLoading}
          >
            {runLoading ? t('common.loading') : t('logs.runs.loadOlder')}
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <>
      <div className="st-page-head">
        <div className="st-page-head__main">
          <h1 className="st-page-head__title">{t('logs.title')}</h1>
          <p className="st-page-head__sub">{t('logs.subtitle')}</p>
        </div>
        <div className="st-page-head__actions">
          <Button
            variant="ghost"
            size="md"
            onClick={refreshActive}
            disabled={activeLoading}
          >
            <KubaiLine icon={RotateCw} size={15} />
            {activeLoading ? t('common.refreshing') : t('common.refresh')}
          </Button>
        </div>
      </div>

      <Tabs
        label={t('logs.tabs.label')}
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as 'deliveries' | 'scheduler')}
        items={[
          {
            value: 'deliveries',
            label: t('logs.tabs.deliveries', { count: deliveries.length }),
            content: deliveriesContent,
          },
          {
            value: 'scheduler',
            label: t('logs.tabs.scheduler', { count: runs.length }),
            content: runsContent,
          },
        ]}
      />
    </>
  );
}
