import * as React from 'react';
import {
  api,
  ApiError,
  type DeliveryLogDto,
  type SchedulerRunDto,
  type SubscriptionDto,
} from '@/client/api/client';
import { formatIsoShort } from '@/client/lib/format';
import { Badge } from '@/components/fabricui/badge';
import { Button } from '@/components/fabricui/button';
import { Skeleton } from '@/components/fabricui/skeleton';
import { Tabs } from '@/components/fabricui/tabs';
import { toast } from '@/components/fabricui/toast';

export interface LogsPageProps {
  subscriptions: SubscriptionDto[];
}

export function LogsPage({ subscriptions }: LogsPageProps) {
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

  const loadDeliveries = React.useCallback(async (before?: string) => {
    setDelLoading(true);
    try {
      const res = await api.listDeliveryLogs({ limit: 25, before });
      setDeliveries((prev) => (before ? [...prev, ...res.items] : res.items));
      setDelNextBefore(res.nextBefore);
      setDelHasMore(res.hasMore);
    } catch (err) {
      toast.error('Failed to load delivery logs', {
        description: err instanceof ApiError ? err.message : 'Request failed',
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
      toast.error('Failed to load scheduler runs', {
        description: err instanceof ApiError ? err.message : 'Request failed',
      });
    } finally {
      setRunLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadDeliveries();
    void loadRuns();
  }, [loadDeliveries, loadRuns]);

  const refreshActive = () => {
    if (activeTab === 'deliveries') {
      void loadDeliveries();
    } else {
      void loadRuns();
    }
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
        <p style={{ margin: '12px 0', fontSize: 13, color: 'var(--fabric-text-dim)' }}>
          No notification delivery logs recorded yet.
        </p>
      ) : (
        <div className="st-log-table-wrap">
          <table className="st-log-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Channel</th>
                <th>Target</th>
                <th>Rule</th>
                <th>Status</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => {
                const subName = d.subscriptionId
                  ? subNameById.get(d.subscriptionId) ?? d.subscriptionId.slice(0, 8)
                  : 'System';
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
                        {d.status}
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
            {delLoading ? 'Loading…' : 'Load older deliveries'}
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
        <p style={{ margin: '12px 0', fontSize: 13, color: 'var(--fabric-text-dim)' }}>
          No hourly scheduler runs recorded yet.
        </p>
      ) : (
        <div className="st-log-table-wrap">
          <table className="st-log-table">
            <thead>
              <tr>
                <th>Started</th>
                <th>Local Hour</th>
                <th>Window</th>
                <th>Checked</th>
                <th>Matched</th>
                <th>Sent</th>
                <th>Auto-renewed</th>
                <th>Status</th>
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
                        {r.inWindow ? 'In window' : 'Off-hour'}
                      </Badge>
                    </td>
                    <td className="tabular">{r.checkedCount}</td>
                    <td className="tabular">{r.matchedCount}</td>
                    <td className="tabular">{r.sentCount}</td>
                    <td className="tabular">{r.autoRenewedCount}</td>
                    <td>
                      <Badge variant={isOk ? 'success' : 'danger'} size="sm" dot>
                        {r.status}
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
            {runLoading ? 'Loading…' : 'Load older runs'}
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <>
      <div className="st-page-head">
        <div>
          <h1 className="st-page-head__title">Activity Logs</h1>
          <p className="st-page-head__sub">
            Notification delivery audit trail and hourly Cron scheduler execution history.
          </p>
        </div>
        <Button variant="ghost" size="md" onClick={refreshActive}>
          Refresh
        </Button>
      </div>

      <Tabs
        label="Activity log views"
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as 'deliveries' | 'scheduler')}
        items={[
          {
            value: 'deliveries',
            label: `Delivery Logs (${deliveries.length})`,
            content: deliveriesContent,
          },
          {
            value: 'scheduler',
            label: `Scheduler Runs (${runs.length})`,
            content: runsContent,
          },
        ]}
      />
    </>
  );
}
