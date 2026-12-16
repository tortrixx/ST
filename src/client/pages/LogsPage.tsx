import * as React from 'react';
import {
  api,
  type DeliveryLogDto,
  type SchedulerRunDto,
  type SubscriptionDto,
} from '@/client/api/client';
import { t as translate, useT } from '@/client/i18n';
import { getErrorMessage } from '@/client/lib/errors';
import { formatIsoShort } from '@/client/lib/format';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { Skeleton } from '@/components/fabricui/skeleton';
import { Tabs } from '@/components/fabricui/tabs';
import { toast } from '@/components/fabricui/toast';

export interface LogsPageProps {
  subscriptions: SubscriptionDto[];
}

const REFRESH_PATH = 'M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6';

export function LogsPage({ subscriptions }: LogsPageProps) {
  const t = useT();
  const [activeTab, setActiveTab] = React.useState<'deliveries' | 'scheduler'>('deliveries');

  const [deliveries, setDeliveries] = React.useState<DeliveryLogDto[]>([]);
  const [delNextBefore, setDelNextBefore] = React.useState<string | null>(null);
  const [delHasMore, setDelHasMore] = React.useState(false);
  const [delLoading, setDelLoading] = React.useState(false);

  const [runs, setRuns] = React.useState<SchedulerRunDto[]>([]);
  const [runNextBefore, setRunNextBefore] = React.useState<string | null>(null);
  const [runHasMore, setRunHasMore] = React.useState(false);
  const [runLoading, setRunLoading] = React.useState(false);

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
    setDelLoading(true);
    try {
      const res = await api.listDeliveryLogs({ limit: 25, before });
      setDeliveries((prev) => (before ? [...prev, ...res.items] : res.items));
      setDelNextBefore(res.nextBefore);
      setDelHasMore(res.hasMore);
    } catch (err) {
      toast.error(translate('logs.toast.deliveriesLoadFailed'), {
        description: getErrorMessage(err, 'logs.toast.unableLoadDeliveries'),
      });
    } finally {
      setDelLoading(false);
    }
  }, []);

  const loadRuns = React.useCallback(async (before?: string) => {
    setRunLoading(true);
    try {
      const res = await api.listSchedulerRuns({ limit: 25, before });
      setRuns((prev) => (before ? [...prev, ...res.items] : res.items));
      setRunNextBefore(res.nextBefore);
      setRunHasMore(res.hasMore);
    } catch (err) {
      toast.error(translate('logs.toast.runsLoadFailed'), {
        description: getErrorMessage(err, 'logs.toast.unableLoadRuns'),
      });
    } finally {
      setRunLoading(false);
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

  const deliveriesContent = (
    <div className="st-form-stack" style={{ padding: '4px 0' }}>
      {delLoading && deliveries.length === 0 ? (
        <div className="st-form-stack">
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={36} />
          <Skeleton shape="block" height={36} />
        </div>
      ) : deliveries.length === 0 ? (
        <p className="st-log-empty">
          <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
            <path d="M3 13 7 5h10l4 8v6H3zM3 13h6l1 2h4l1-2h6" />
          </svg>
          {t('logs.deliveries.empty')}
        </p>
      ) : (
        <div className="st-log-table-wrap">
          <table className="st-log-table">
            <thead>
              <tr>
                <th>{t('logs.deliveries.time')}</th>
                <th>{t('logs.deliveries.channel')}</th>
                <th>{t('logs.deliveries.target')}</th>
                <th>{t('logs.deliveries.rule')}</th>
                <th>{t('logs.deliveries.status')}</th>
                <th>{t('logs.deliveries.detail')}</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => {
                const subName = d.subscriptionId
                  ? subNameById.get(d.subscriptionId) ?? d.subscriptionId.slice(0, 8)
                  : t('logs.system');
                const ok = d.status === 'sent' || d.status === 'ok';
                return (
                  <tr key={d.id}>
                    <td className="tabular" style={{ whiteSpace: 'nowrap' }}>
                      {formatIsoShort(d.createdAt)}
                    </td>
                    <td className="mono">{d.channelId}</td>
                    <td>{subName}</td>
                    <td className="mono">{d.ruleKey}</td>
                    <td>
                      <Badge variant={ok ? 'success' : 'danger'} size="sm" dot>
                        {deliveryStatusLabel(d.status)}
                      </Badge>
                    </td>
                    <td style={{ maxWidth: 300, wordBreak: 'break-word', color: 'var(--fabric-text-mid)' }}>
                      {d.errorMessage || d.responseExcerpt || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
      ) : runs.length === 0 ? (
        <p className="st-log-empty">
          <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
            <circle cx="12" cy="13" r="8" /><path d="M9 2h6M12 5V2m0 11V8" />
          </svg>
          {t('logs.runs.empty')}
        </p>
      ) : (
        <div className="st-log-table-wrap">
          <table className="st-log-table">
            <thead>
              <tr>
                <th>{t('logs.runs.started')}</th>
                <th>{t('logs.runs.localHour')}</th>
                <th>{t('logs.runs.window')}</th>
                <th>{t('logs.runs.checked')}</th>
                <th>{t('logs.runs.matched')}</th>
                <th>{t('logs.runs.sent')}</th>
                <th>{t('logs.runs.autoRenewed')}</th>
                <th>{t('logs.runs.status')}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => {
                const isOk = r.status === 'ok' || r.status === 'completed';
                return (
                  <tr key={r.id}>
                    <td className="tabular" style={{ whiteSpace: 'nowrap' }}>
                      {formatIsoShort(r.startedAt)}
                    </td>
                    <td className="tabular">
                      {String(r.localHour).padStart(2, '0')}:00 ({r.timezone})
                    </td>
                    <td>
                      <Badge size="sm" variant={r.inWindow ? 'solid' : 'default'}>
                        {r.inWindow ? t('logs.runs.inWindow') : t('logs.runs.offHour')}
                      </Badge>
                    </td>
                    <td className="tabular">{r.checkedCount}</td>
                    <td className="tabular">{r.matchedCount}</td>
                    <td className="tabular">{r.sentCount}</td>
                    <td className="tabular">{r.autoRenewedCount}</td>
                    <td>
                      <Badge variant={isOk ? 'success' : 'danger'} size="sm" dot>
                        {runStatusLabel(r.status)}
                      </Badge>
                      {r.reason && (
                        <div style={{ fontSize: 11.5, color: 'var(--fabric-text-dim)', marginTop: 2 }}>
                          {r.reason}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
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
            <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
              <path d={REFRESH_PATH} />
            </svg>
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
