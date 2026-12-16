import * as React from 'react';
import {
  api,
  ApiError,
  type AuthSession,
  type DashboardDto,
  type SubscriptionDto,
} from '@/client/api/client';
import Activity from 'kubai-icons-react/line/icons/activity';
import ChartColumnIncreasing from 'kubai-icons-react/line/icons/chart-column-increasing';
import LayoutGrid from 'kubai-icons-react/line/icons/layout-grid';
import LogOut from 'kubai-icons-react/line/icons/log-out';
import Search from 'kubai-icons-react/line/icons/search';
import Settings from 'kubai-icons-react/line/icons/settings';
import { KubaiLine } from '@/client/components/AppIcons';
import { BrandMark } from '@/client/components/BrandMark';
import { LanguageSwitch } from '@/client/components/LanguageSwitch';
import { formatCategoryLabel } from '@/client/lib/format';
import { useSystemTheme } from '@/client/lib/theme';
import { getErrorMessage } from '@/client/lib/errors';
import { t as translate, useT } from '@/client/i18n';
import { AuthGate } from '@/client/pages/AuthGate';
import { OverviewPage } from '@/client/pages/OverviewPage';
import { Button } from '@/components/fabricui/button';
import { CommandMenu, type CommandGroup, type CommandItem } from '@/components/fabricui/command';
import { Skeleton } from '@/components/fabricui/skeleton';
import { Toaster, toast } from '@/components/fabricui/toast';
import { TooltipProvider } from '@/components/fabricui/tooltip';

const SubscriptionDialog = React.lazy(async () => ({
  default: (await import('@/client/components/SubscriptionDialog')).SubscriptionDialog,
}));
const AnalyticsPage = React.lazy(async () => ({ default: (await import('@/client/pages/AnalyticsPage')).AnalyticsPage }));
const LogsPage = React.lazy(async () => ({ default: (await import('@/client/pages/LogsPage')).LogsPage }));
const SettingsPage = React.lazy(async () => ({ default: (await import('@/client/pages/SettingsPage')).SettingsPage }));

type AppView = 'overview' | 'analytics' | 'logs' | 'settings';

const VIEW_ICONS = {
  overview:
    '<rect x="3" y="3" width="7.5" height="7.5" rx="1.8" /><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.8" /><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.8" /><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.8" />',
  analytics: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />',
  logs: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />',
  settings:
    '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h9M17 18h3" /><circle cx="15" cy="6" r="2" /><circle cx="9" cy="12" r="2" /><circle cx="15" cy="18" r="2" />',
  plus: '<path d="M12 5v14M5 12h14" />',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />',
  sub: '<rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18" />',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />',
  search:
    '<path d="M17 17L21 21" /><path d="M19 11C19 6.58172 15.4183 3 11 3C6.58172 3 3 6.58172 3 11C3 15.4183 6.58172 19 11 19C15.4183 19 19 15.4183 19 11Z" />',
} as const;

const NAV_ICON_COMPONENTS = {
  overview: LayoutGrid,
  analytics: ChartColumnIncreasing,
  logs: Activity,
  settings: Settings,
} as const;

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl';

const NAV_ORDER: Array<{ view: AppView; labelKey: 'nav.overview' | 'nav.analytics' | 'nav.logs' | 'nav.settings'; hintKey: 'nav.overviewHint' | 'nav.analyticsHint' | 'nav.logsHint' | 'nav.settingsHint'; key: string }> = [
  { view: 'overview', labelKey: 'nav.overview', hintKey: 'nav.overviewHint', key: 'O' },
  { view: 'analytics', labelKey: 'nav.analytics', hintKey: 'nav.analyticsHint', key: 'A' },
  { view: 'logs', labelKey: 'nav.logs', hintKey: 'nav.logsHint', key: 'L' },
  { view: 'settings', labelKey: 'nav.settings', hintKey: 'nav.settingsHint', key: 'S' },
];

export function App() {
  const t = useT();
  const theme = useSystemTheme();
  const [session, setSession] = React.useState<AuthSession | null>(null);
  const [sessionLoading, setSessionLoading] = React.useState(true);
  const [sessionLoadError, setSessionLoadError] = React.useState<string | null>(null);

  const [view, setView] = React.useState<AppView>('overview');
  const [dashboard, setDashboard] = React.useState<DashboardDto | null>(null);
  const [subscriptions, setSubscriptions] = React.useState<SubscriptionDto[]>([]);
  const [dataLoading, setDataLoading] = React.useState(false);

  // Keep per-row locks across navigation. A new session gets a separate set.
  const pendingRenewals = React.useRef(new Set<string>());
  const [renewingIds, setRenewingIds] = React.useState<ReadonlySet<string>>(new Set());

  // Global subscription dialog (create or edit)
  const [dialogOpen, setDialogOpen] = React.useState(false);
  // undefined until the first open. Keep the mounted dialog for native focus restoration.
  const [editingSubId, setEditingSubId] = React.useState<string | null>();

  // Global CommandMenu (rendered at root stacking context outside sticky topbar)
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const cmdTriggerRef = React.useRef<HTMLButtonElement>(null);
  const navSequenceRef = React.useRef<{ at: number } | null>(null);

  const handleCmdOpenChange = React.useCallback((nextOpen: boolean) => {
    setCmdOpen(nextOpen);
    if (!nextOpen) {
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!active || active === document.body || active.closest('.st-cmd-portal')) {
          cmdTriggerRef.current?.focus({ preventScroll: true });
        }
      });
    }
  }, []);

  // A slow previous refresh must not undo a newer edit or repopulate a signed-out shell.
  const refreshVersion = React.useRef(0);
  const refreshData = React.useCallback(async () => {
    const version = ++refreshVersion.current;
    setDataLoading(true);
    try {
      const [dash, subs] = await Promise.all([api.getDashboard(), api.listSubscriptions()]);
      if (version !== refreshVersion.current) return;
      setDashboard(dash);
      setSubscriptions(subs.items);
    } catch (err) {
      if (version !== refreshVersion.current) return;
      if (err instanceof ApiError && err.status === 401) {
        // Central 401 handler (`st:unauthorized`) switches the shell to the sign-in screen.
        return;
      }
      toast.error(translate('session.syncFailed'), {
        description: getErrorMessage(err, 'session.workerUnreachable'),
      });
    } finally {
      if (version === refreshVersion.current) setDataLoading(false);
    }
  }, []);

  // Any API call that reports 401 (expired/revoked session) drops back to the sign-in screen.
  React.useEffect(() => {
    const onUnauthorized = () => {
      setSession((prev) => (prev ? { ...prev, authenticated: false } : prev));
      refreshVersion.current++;
      pendingRenewals.current = new Set();
      setRenewingIds(new Set());
      setDataLoading(false);
      setDashboard(null);
      setSubscriptions([]);
      setCmdOpen(false);
      setDialogOpen(false);
      setEditingSubId(undefined);
      toast.error(translate('session.expired'));
    };
    window.addEventListener('st:unauthorized', onUnauthorized);
    return () => window.removeEventListener('st:unauthorized', onUnauthorized);
  }, []);

  const loadSession = React.useCallback(async () => {
    setSessionLoading(true);
    setSessionLoadError(null);
    try {
      const s = await api.getSession();
      setSession(s);
      if (s.authenticated && !s.setupRequired) {
        await refreshData();
      }
    } catch (err) {
      // Distinguish "server unreachable" from "signed out": keep a retry screen instead of showing
      // the login form (which would mislead a user who still has a valid session cookie).
      setSessionLoadError(getErrorMessage(err, 'session.workerUnreachable'));
    } finally {
      setSessionLoading(false);
    }
  }, [refreshData]);

  React.useEffect(() => {
    void loadSession();
  }, [loadSession]);

  const handleLogout = React.useCallback(async () => {
    try {
      await api.logout();
      refreshVersion.current++;
      pendingRenewals.current = new Set();
      setRenewingIds(new Set());
      setDataLoading(false);
      setDashboard(null);
      setSubscriptions([]);
      setCmdOpen(false);
      setDialogOpen(false);
      setEditingSubId(undefined);
      setSession((prev) =>
        prev
          ? { ...prev, authenticated: false }
          : { authenticated: false, setupRequired: false },
      );
      toast.info(translate('session.signedOut'));
    } catch (err) {
      toast.error(translate('session.logoutFailed'), {
        description: getErrorMessage(err),
      });
    }
  }, []);

  const handleQuickRenew = React.useCallback(
    async (id: string) => {
      const pending = pendingRenewals.current;
      if (pending.has(id)) return;
      pending.add(id);
      setRenewingIds(new Set(pending));
      try {
        const res = await api.renewSubscription(id, {});
        if (pending !== pendingRenewals.current) return;
        toast.success(t('overview.toast.renewed'), {
          description: t('overview.toast.renewedDesc', {
            name: res.subscription.name,
            date: res.subscription.nextBillingDate,
          }),
        });
        await refreshData();
      } catch (err) {
        if (pending !== pendingRenewals.current) return;
        toast.error(t('overview.toast.renewFailed'), {
          description: getErrorMessage(err, 'overview.toast.unableRenew'),
        });
      } finally {
        pending.delete(id);
        if (pending === pendingRenewals.current) setRenewingIds(new Set(pending));
      }
    },
    [refreshData, t],
  );

  const openNewSubscription = React.useCallback(() => {
    setEditingSubId(null);
    setDialogOpen(true);
  }, []);

  const openEditSubscription = React.useCallback((id: string) => {
    if (pendingRenewals.current.has(id)) return;
    setEditingSubId(id);
    setDialogOpen(true);
  }, []);

  // Global shortcuts: G then O/A/L/S to navigate, N for a new subscription.
  React.useEffect(() => {
    if (!session?.authenticated || session.setupRequired) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.repeat) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (
        cmdOpen ||
        dialogOpen ||
        document.querySelector('dialog[open], .dlg[data-open], .sheet[data-open], .cmd[data-open]')
      ) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'g') {
        navSequenceRef.current = { at: Date.now() };
        return;
      }
      if (navSequenceRef.current && Date.now() - navSequenceRef.current.at < 1500) {
        const routes: Record<string, AppView> = {
          o: 'overview',
          a: 'analytics',
          l: 'logs',
          s: 'settings',
        };
        const dest = routes[key];
        if (dest) {
          event.preventDefault();
          navSequenceRef.current = null;
          setView(dest);
        }
        return;
      }
      if (key === 'n') {
        event.preventDefault();
        openNewSubscription();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session?.authenticated, session?.setupRequired, cmdOpen, dialogOpen, openNewSubscription]);

  // Reset scroll when switching views.
  React.useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [view]);

  const existingCategories = React.useMemo(
    () =>
      Array.from(new Set(subscriptions.map((sub) => sub.category.trim()).filter(Boolean))),
    [subscriptions],
  );

  const commandGroups = React.useMemo<CommandGroup[]>(() => {
    const groups: CommandGroup[] = [
      {
        name: t('command.group.navigate'),
        items: [
          {
            id: 'nav:overview',
            label: t('command.nav.overview'),
            icon: 'overview',
            keys: ['G', 'O'],
            words: `${t('command.nav.overviewWords')} overview home dashboard list`,
          },
          {
            id: 'nav:analytics',
            label: t('command.nav.analytics'),
            icon: 'analytics',
            keys: ['G', 'A'],
            words: `${t('command.nav.analyticsWords')} analytics charts mrr arr spend`,
          },
          {
            id: 'nav:logs',
            label: t('command.nav.logs'),
            icon: 'logs',
            keys: ['G', 'L'],
            words: `${t('command.nav.logsWords')} logs deliveries scheduler cron`,
          },
          {
            id: 'nav:settings',
            label: t('command.nav.settings'),
            icon: 'settings',
            keys: ['G', 'S'],
            words: `${t('command.nav.settingsWords')} settings preferences channels backup security`,
          },
        ],
      },
      {
        name: t('command.group.actions'),
        items: [
          {
            id: 'act:new',
            label: t('command.act.new'),
            icon: 'plus',
            keys: ['N'],
            words: `${t('command.act.newWords')} new create add`,
          },
          {
            id: 'act:refresh',
            label: t('command.act.refresh'),
            icon: 'refresh',
            words: `${t('command.act.refreshWords')} refresh reload sync`,
          },
          {
            id: 'act:logout',
            label: t('command.act.logout'),
            icon: 'logout',
            words: `${t('command.act.logoutWords')} logout sign out`,
          },
        ],
      },
    ];

    if (subscriptions.length > 0) {
      groups.push({
        name: t('command.group.subscriptions'),
        items: subscriptions.slice(0, 15).map((sub) => ({
          id: `sub:${sub.id}`,
          label: `${sub.name}${sub.category ? ` · ${formatCategoryLabel(sub.category)}` : ''}`,
          icon: 'sub',
          words: `${sub.currency} ${sub.nextBillingDate} ${sub.status} ${sub.category}`,
        })),
      });
    }
    return groups;
  }, [subscriptions, t]);

  const handleCommandRun = React.useCallback(
    (item: CommandItem) => {
      if (item.id === 'nav:overview') setView('overview');
      else if (item.id === 'nav:analytics') setView('analytics');
      else if (item.id === 'nav:logs') setView('logs');
      else if (item.id === 'nav:settings') setView('settings');
      else if (item.id === 'act:new') openNewSubscription();
      else if (item.id === 'act:refresh') void refreshData();
      else if (item.id === 'act:logout') void handleLogout();
      else if (item.id.startsWith('sub:')) {
        const id = item.id.slice(4);
        setView('overview');
        openEditSubscription(id);
      }
    },
    [openNewSubscription, openEditSubscription, refreshData, handleLogout],
  );

  const authenticated = Boolean(session && session.authenticated && !session.setupRequired);

  return (
    <TooltipProvider>
      <div className="fui">
        <Toaster />

        {sessionLoading ? (
          <div className="st-auth-page">
            <div className="st-auth-card" aria-busy="true">
              <span className="sr-only">{t('app.session.loading')}</span>
              <Skeleton shape="line" width="40%" />
              <Skeleton shape="block" height={36} />
              <Skeleton shape="block" height={36} />
            </div>
          </div>
        ) : sessionLoadError && !authenticated ? (
          <div className="st-auth-page">
            <div className="st-auth-card" role="alert">
              <div className="st-auth-card__head">
                <div className="st-brand">
                  <span className="st-brand__mark" aria-hidden="true">
                    <BrandMark />
                  </span>
                  <span className="st-brand__title">SubsTracker</span>
                </div>
                <LanguageSwitch />
              </div>
              <div>
                <h1 className="st-auth-card__title">{t('session.loadErrorTitle')}</h1>
                <p className="st-auth-card__desc">{t('session.loadErrorBody')}</p>
                <p role="status" style={{ fontSize: 12.5, color: 'var(--fabric-text-dim)', margin: '8px 0 16px' }}>
                  {sessionLoadError}
                </p>
                <Button variant="primary" onClick={() => void loadSession()}>
                  {t('session.retry')}
                </Button>
              </div>
            </div>
          </div>
        ) : !authenticated ? (
          <AuthGate
            session={session ?? { authenticated: false, setupRequired: false }}
            onAuthenticated={loadSession}
          />
        ) : (
          <div className="st-shell">
            <a className="st-skip-link" href="#main-content">
              {t('app.skipToContent')}
            </a>

            <header className="st-topbar">
              <div className="st-topbar__inner">
                <div className="st-topbar__left">
                  <button
                    type="button"
                    className="st-brand"
                    data-testid="brand"
                    onClick={() => setView('overview')}
                    aria-label={`SubsTracker — ${t('nav.overviewHint')}`}
                  >
                    <span className="st-brand__mark" aria-hidden="true">
                      <BrandMark />
                    </span>
                    <span className="st-brand__title">SubsTracker</span>
                  </button>

                  <nav className="st-nav" aria-label={t('app.primaryNav')}>
                    {NAV_ORDER.map((item) => {
                      const active = view === item.view;
                      const Icon = NAV_ICON_COMPONENTS[item.view];
                      return (
                        <button
                          key={item.view}
                          type="button"
                          className="st-nav__btn"
                          data-view={item.view}
                          aria-current={active ? 'page' : undefined}
                          title={`${t(item.hintKey)} · G → ${item.key}`}
                          onClick={() => setView(item.view)}
                        >
                          <KubaiLine icon={Icon} size={17} />
                          <span>{t(item.labelKey)}</span>
                        </button>
                      );
                    })}
                  </nav>
                </div>

                <div className="st-topbar__actions">
                  <LanguageSwitch />
                  <button
                    ref={cmdTriggerRef}
                    type="button"
                    className="st-cmd-btn"
                    data-testid="command-trigger"
                    aria-haspopup="dialog"
                    aria-expanded={cmdOpen}
                    aria-label={t('shortcut.openCommand')}
                    title={`${t('shortcut.openCommand')} (${MOD_KEY}K)`}
                    data-tip={t('shortcut.openCommand')}
                    data-side="bottom"
                    onClick={() => setCmdOpen(true)}
                  >
                    <KubaiLine icon={Search} size={15} />
                    <span className="st-cmd-btn__label">{t('app.commandTrigger')}</span>
                    <span className="st-cmd-btn__keys" aria-hidden="true">
                      <kbd>{MOD_KEY}</kbd>
                      <kbd>K</kbd>
                    </span>
                  </button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="st-signout-btn"
                    data-testid="signout-btn"
                    onClick={() => void handleLogout()}
                    aria-label={t('action.signOut')}
                    title={t('action.signOut')}
                  >
                    <KubaiLine icon={LogOut} size={15} />
                    <span className="st-signout-btn__label">{t('action.signOut')}</span>
                  </Button>
                </div>
              </div>
            </header>

            <main id="main-content" className="st-main" tabIndex={-1}>
              {view === 'overview' && (
                <OverviewPage
                  dashboard={dashboard}
                  subscriptions={subscriptions}
                  loading={dataLoading}
                  onCreateNew={openNewSubscription}
                  onOpenSubscription={openEditSubscription}
                  onRefresh={refreshData}
                  onQuickRenew={handleQuickRenew}
                  renewingIds={renewingIds}
                />
              )}
              <React.Suspense fallback={<Skeleton shape="block" height={160} />}>
                {view === 'analytics' && (
                  <AnalyticsPage
                    dashboard={dashboard}
                    subscriptions={subscriptions}
                    theme={theme}
                    loading={dataLoading}
                  />
                )}
                {view === 'logs' && (
                  <LogsPage subscriptions={subscriptions} timezone={dashboard?.timezone} />
                )}
                {view === 'settings' && <SettingsPage onSettingsChanged={refreshData} />}
              </React.Suspense>
            </main>

            <nav className="st-mobile-nav" aria-label={t('app.mobileNav')}>
              {NAV_ORDER.map((item) => {
                const active = view === item.view;
                const Icon = NAV_ICON_COMPONENTS[item.view];
                return (
                  <button
                    key={item.view}
                    type="button"
                    className="st-mobile-nav__btn"
                    data-view={item.view}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setView(item.view)}
                  >
                    <KubaiLine icon={Icon} size={20} />
                    <span>{t(item.labelKey)}</span>
                  </button>
                );
              })}
            </nav>

            <div className="st-cmd-portal">
              <CommandMenu
                open={cmdOpen}
                onOpenChange={handleCmdOpenChange}
                groups={commandGroups}
                icons={VIEW_ICONS}
                onRun={handleCommandRun}
                triggerLabel={t('app.commandTrigger')}
                placeholder={t('command.placeholder')}
              />
            </div>

            {editingSubId !== undefined && (
              <React.Suspense fallback={<span role="status">{t('common.loading')}</span>}>
                <SubscriptionDialog
                  open={dialogOpen}
                  onOpenChange={setDialogOpen}
                  subscriptionId={editingSubId}
                  defaultCurrency={dashboard?.defaultCurrency ?? 'CNY'}
                  defaultToday={dashboard?.today}
                  defaultTimezone={dashboard?.timezone}
                  existingCategories={existingCategories}
                  onSaved={refreshData}
                />
              </React.Suspense>
            )}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
