import * as React from 'react';
import {
  api,
  ApiError,
  type AuthSession,
  type DashboardDto,
  type SubscriptionDto,
} from '@/client/api/client';
import { SubscriptionSheet } from '@/client/components/SubscriptionSheet';
import { AnalyticsPage } from '@/client/pages/AnalyticsPage';
import { AuthGate } from '@/client/pages/AuthGate';
import { LogsPage } from '@/client/pages/LogsPage';
import { OverviewPage } from '@/client/pages/OverviewPage';
import { SettingsPage } from '@/client/pages/SettingsPage';
import { Button } from '@/components/fabricui/button';
import { CommandMenu, type CommandGroup, type CommandItem } from '@/components/fabricui/command';
import { Skeleton } from '@/components/fabricui/skeleton';
import { Toaster, toast } from '@/components/fabricui/toast';
import { TooltipProvider } from '@/components/fabricui/tooltip';

type AppView = 'overview' | 'analytics' | 'logs' | 'settings';

const CMD_ICONS: Record<string, string> = {
  home: '<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />',
  logs: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />',
  settings: '<circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />',
  plus: '<path d="M12 5v14M5 12h14" />',
  theme: '<circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />',
  sub: '<rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18" />',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />',
};

function readInitialTheme(): 'dark' | 'light' {
  try {
    const attr = document.documentElement.getAttribute('data-theme');
    if (attr === 'light' || attr === 'dark') return attr;
    const saved = localStorage.getItem('substracker_theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore
  }
  return 'dark';
}

export function App() {
  const [theme, setTheme] = React.useState<'dark' | 'light'>(readInitialTheme);
  const [session, setSession] = React.useState<AuthSession | null>(null);
  const [sessionLoading, setSessionLoading] = React.useState(true);

  const [view, setView] = React.useState<AppView>('overview');
  const [dashboard, setDashboard] = React.useState<DashboardDto | null>(null);
  const [subscriptions, setSubscriptions] = React.useState<SubscriptionDto[]>([]);
  const [dataLoading, setDataLoading] = React.useState(false);

  // Global Subscription Sheet (create or edit)
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [editingSubId, setEditingSubId] = React.useState<string | null>(null);

  // Global CommandMenu (rendered at root stacking context outside sticky topbar)
  const [cmdOpen, setCmdOpen] = React.useState(false);
  const cmdTriggerRef = React.useRef<HTMLButtonElement>(null);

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

  React.useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('substracker_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = React.useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const refreshData = React.useCallback(async () => {
    setDataLoading(true);
    try {
      const [dash, subs] = await Promise.all([api.getDashboard(), api.listSubscriptions()]);
      setDashboard(dash);
      setSubscriptions(subs.items);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession((prev) => (prev ? { ...prev, authenticated: false } : prev));
        return;
      }
      toast.error('Failed to sync workspace', {
        description: err instanceof ApiError ? err.message : 'Network error',
      });
    } finally {
      setDataLoading(false);
    }
  }, []);

  const loadSession = React.useCallback(async () => {
    setSessionLoading(true);
    try {
      const s = await api.getSession();
      setSession(s);
      if (s.authenticated && !s.setupRequired) {
        await refreshData();
      }
    } catch (err) {
      toast.error('Unable to verify session', {
        description: err instanceof ApiError ? err.message : 'Worker API unreachable',
      });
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
      setDashboard(null);
      setSubscriptions([]);
      setSession((prev) => (prev ? { ...prev, authenticated: false } : { authenticated: false, setupRequired: false }));
      toast.info('Signed out');
    } catch (err) {
      toast.error('Logout failed', {
        description: err instanceof ApiError ? err.message : 'Request failed',
      });
    }
  }, []);

  const openNewSubscription = React.useCallback(() => {
    setEditingSubId(null);
    setSheetOpen(true);
  }, []);

  const openEditSubscription = React.useCallback((id: string) => {
    setEditingSubId(id);
    setSheetOpen(true);
  }, []);

  const existingCategories = React.useMemo(
    () => Array.from(new Set(subscriptions.map((s) => s.category.trim()).filter(Boolean))),
    [subscriptions],
  );

  const commandGroups = React.useMemo<CommandGroup[]>(() => {
    const groups: CommandGroup[] = [
      {
        name: 'Navigate',
        items: [
          { id: 'nav:overview', label: 'Overview & Subscriptions', icon: 'home', keys: ['G', 'O'], words: 'home dashboard list' },
          { id: 'nav:analytics', label: 'Analytics & Cashflow', icon: 'chart', keys: ['G', 'A'], words: 'charts mrr arr spend' },
          { id: 'nav:logs', label: 'Activity Logs', icon: 'logs', keys: ['G', 'L'], words: 'deliveries scheduler cron' },
          { id: 'nav:settings', label: 'Settings & Channels', icon: 'settings', keys: ['G', 'S'], words: 'preferences channels backup security' },
        ],
      },
      {
        name: 'Actions',
        items: [
          { id: 'act:new', label: 'New subscription', icon: 'plus', keys: ['N'], words: 'create add' },
          { id: 'act:theme', label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`, icon: 'theme', words: 'dark light mode appearance' },
          { id: 'act:refresh', label: 'Refresh workspace data', icon: 'refresh', words: 'reload sync' },
          { id: 'act:logout', label: 'Sign out', icon: 'logout', words: 'exit lock' },
        ],
      },
    ];

    if (subscriptions.length > 0) {
      groups.push({
        name: 'Subscriptions',
        items: subscriptions.slice(0, 15).map((s) => ({
          id: `sub:${s.id}`,
          label: `${s.name}${s.category ? ` · ${s.category}` : ''}`,
          icon: 'sub',
          words: `${s.currency} ${s.nextBillingDate} ${s.status}`,
        })),
      });
    }
    return groups;
  }, [theme, subscriptions]);

  const handleCommandRun = React.useCallback(
    (item: CommandItem) => {
      if (item.id === 'nav:overview') setView('overview');
      else if (item.id === 'nav:analytics') setView('analytics');
      else if (item.id === 'nav:logs') setView('logs');
      else if (item.id === 'nav:settings') setView('settings');
      else if (item.id === 'act:new') openNewSubscription();
      else if (item.id === 'act:theme') toggleTheme();
      else if (item.id === 'act:refresh') void refreshData();
      else if (item.id === 'act:logout') void handleLogout();
      else if (item.id.startsWith('sub:')) {
        const id = item.id.slice(4);
        setView('overview');
        openEditSubscription(id);
      }
    },
    [openNewSubscription, openEditSubscription, toggleTheme, refreshData, handleLogout],
  );

  return (
    <TooltipProvider>
      <div className="fui">
        <Toaster />

        {sessionLoading ? (
          <div className="st-auth-page">
            <div className="st-auth-card">
              <Skeleton shape="line" width="40%" />
              <Skeleton shape="block" height={36} />
              <Skeleton shape="block" height={36} />
            </div>
          </div>
        ) : !session || session.setupRequired || !session.authenticated ? (
          <AuthGate
            session={session ?? { authenticated: false, setupRequired: false }}
            theme={theme}
            onToggleTheme={toggleTheme}
            onAuthenticated={loadSession}
          />
        ) : (
          <div className="st-shell">
            <header className="st-topbar">
              <div className="st-topbar__inner">
                <div style={{ display: 'flex', alignItems: 'center', gap: 20, minWidth: 0 }}>
                  <div className="st-brand">
                    <span className="st-brand__mark" aria-hidden="true">ST</span>
                    <span className="st-brand__title">SubsTracker</span>
                  </div>

                  <nav className="st-nav" aria-label="Primary navigation">
                    <button
                      type="button"
                      className="st-nav__btn"
                      aria-current={view === 'overview' ? 'page' : undefined}
                      onClick={() => setView('overview')}
                    >
                      Overview
                    </button>
                    <button
                      type="button"
                      className="st-nav__btn"
                      aria-current={view === 'analytics' ? 'page' : undefined}
                      onClick={() => setView('analytics')}
                    >
                      Analytics
                    </button>
                    <button
                      type="button"
                      className="st-nav__btn"
                      aria-current={view === 'logs' ? 'page' : undefined}
                      onClick={() => setView('logs')}
                    >
                      Activity Logs
                    </button>
                    <button
                      type="button"
                      className="st-nav__btn"
                      aria-current={view === 'settings' ? 'page' : undefined}
                      onClick={() => setView('settings')}
                    >
                      Settings
                    </button>
                  </nav>
                </div>

                <div className="st-topbar__actions">
                  <button
                    ref={cmdTriggerRef}
                    type="button"
                    className="fui fui-command cmd-trigger"
                    aria-haspopup="dialog"
                    aria-expanded={cmdOpen}
                    onClick={() => setCmdOpen(true)}
                  >
                    <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M17 17L21 21" />
                      <path d="M19 11C19 6.58172 15.4183 3 11 3C6.58172 3 3 6.58172 3 11C3 15.4183 6.58172 19 11 19C15.4183 19 19 15.4183 19 11Z" />
                    </svg>
                    <span className="cmd-trigger__label">Command…</span>
                    <span className="keys" aria-hidden="true"><kbd>⌘</kbd><kbd>K</kbd></span>
                  </button>

                  <button
                    type="button"
                    className="st-icon-btn"
                    onClick={toggleTheme}
                    aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                    data-tip={theme === 'dark' ? 'Light mode' : 'Dark mode'}
                    data-side="bottom"
                  >
                    {theme === 'dark' ? (
                      <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="12" cy="12" r="4" />
                        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                      </svg>
                    ) : (
                      <svg className="icon icon--sm" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z" />
                      </svg>
                    )}
                  </button>

                  <Button variant="ghost" size="sm" onClick={() => void handleLogout()}>
                    Sign out
                  </Button>
                </div>
              </div>
            </header>

            <main className="st-main">
              {view === 'overview' && (
                <OverviewPage
                  dashboard={dashboard}
                  subscriptions={subscriptions}
                  loading={dataLoading}
                  onCreateNew={openNewSubscription}
                  onOpenSubscription={openEditSubscription}
                  onRefresh={refreshData}
                />
              )}
              {view === 'analytics' && (
                <AnalyticsPage
                  dashboard={dashboard}
                  subscriptions={subscriptions}
                  theme={theme}
                />
              )}
              {view === 'logs' && <LogsPage subscriptions={subscriptions} />}
              {view === 'settings' && <SettingsPage onSettingsChanged={refreshData} />}
            </main>

            <div className="st-cmd-portal">
              <CommandMenu
                open={cmdOpen}
                onOpenChange={handleCmdOpenChange}
                groups={commandGroups}
                icons={CMD_ICONS}
                onRun={handleCommandRun}
                triggerLabel="Command…"
                placeholder="Jump to view, subscription, or action…"
              />
            </div>

            <SubscriptionSheet
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              subscriptionId={editingSubId}
              defaultCurrency={dashboard?.defaultCurrency ?? 'CNY'}
              defaultToday={dashboard?.today}
              existingCategories={existingCategories}
              onSaved={refreshData}
            />
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
