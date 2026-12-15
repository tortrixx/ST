import type {
  CalendarType,
  ChannelId,
  ExchangeRates,
  IntervalUnit,
  PaymentRecord,
  RenewalPolicy,
  Subscription,
  SubscriptionStatus,
  YmdString,
} from '@/domain/types';

export interface AuthSession {
  authenticated: boolean;
  setupRequired: boolean;
  username?: string;
}

export interface SubscriptionDto extends Subscription {
  daysRemaining: number;
  nextReminderDate: YmdString | null;
  lunarNextBillingDate: string | null;
}

export interface SubscriptionInput {
  name: string;
  category?: string;
  status?: SubscriptionStatus;
  renewalPolicy?: RenewalPolicy;
  calendarType?: CalendarType;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  endOfMonth?: boolean;
  startDate?: YmdString | null;
  nextBillingDate: YmdString;
  amount?: number | null;
  currency?: string;
  reminderOffsetsDays?: number[];
  overdueRepeatHours?: number | null;
  notes?: string;
}

export interface RenewInput {
  paidAt?: YmdString;
  amount?: number | null;
  cycles?: number;
  note?: string;
}

export interface SchedulerRunDto {
  id: string;
  startedAt: string;
  finishedAt: string;
  timezone: string;
  localHour: number;
  inWindow: boolean;
  checkedCount: number;
  matchedCount: number;
  dedupedCount: number;
  sentCount: number;
  autoRenewedCount: number;
  status: string;
  reason: string;
}

export interface DeliveryLogDto {
  id: string;
  runId: string;
  subscriptionId: string | null;
  ruleKey: string;
  channelId: ChannelId;
  status: string;
  errorMessage: string | null;
  responseExcerpt: string | null;
  createdAt: string;
}

export interface DashboardCategoryBreakdown {
  category: string;
  count: number;
  mrrNormalized: number;
  arrNormalized: number;
}

export interface DashboardDto {
  defaultCurrency: string;
  timezone: string;
  today: YmdString;
  mrrNormalized: number;
  arrNormalized: number;
  actualSpentThisMonth: number;
  actualSpentThisYear: number;
  counts: {
    active: number;
    paused: number;
    canceled: number;
    overdue: number;
    dueWithin7Days: number;
    dueWithin30Days: number;
  };
  upcoming7Days: SubscriptionDto[];
  upcoming30Days: SubscriptionDto[];
  categoryBreakdown: DashboardCategoryBreakdown[];
  exchangeRates: ExchangeRates & { source?: string };
  latestSchedulerRun: SchedulerRunDto | null;
}

export interface SettingsDto {
  adminUsername: string;
  timezone: string;
  digestHour: number | null;
  defaultCurrency: string;
  setupCompleted: boolean;
  hasThirdPartyToken: boolean;
}

export interface ChannelDto {
  id: ChannelId;
  label: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secretFields: string[];
  hasSecret: Record<string, boolean>;
  updatedAt: string | null;
}

export interface ChannelTestResult {
  ok: boolean;
  channelId: ChannelId;
  error?: string;
  responseExcerpt?: string;
}

export interface BackupPayload {
  version: number;
  exportedAt: string;
  settings: {
    timezone: string;
    digestHour: number | null;
    defaultCurrency: string;
  };
  subscriptions: Subscription[];
  payments: PaymentRecord[];
  channels: Array<{
    id: ChannelId;
    enabled: boolean;
    config: Record<string, unknown>;
    updatedAt: string | null;
  }>;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let lastUnauthorizedEmit = 0;

/** Broadcast session expiry once per burst so the shell can switch to the login screen. */
function notifyUnauthorized(): void {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  if (now - lastUnauthorizedEmit < 2000) return;
  lastUnauthorizedEmit = now;
  window.dispatchEvent(new CustomEvent('st:unauthorized'));
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers,
  });

  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const errMsg =
      (json && typeof json.error === 'string' && json.error) ||
      (json && typeof json.message === 'string' && json.message) ||
      `Request failed (${res.status})`;
    const code = json && typeof json.code === 'string' ? json.code : undefined;
    // Only a real session failure (UNAUTHORIZED) should drop the shell to the login screen.
    // 401s such as INVALID_PASSWORD (wrong current password on the settings page) or
    // INVALID_CREDENTIALS (login form) must stay in place and show their own error.
    if (res.status === 401 && code === 'UNAUTHORIZED' && !path.startsWith('/api/auth/')) {
      notifyUnauthorized();
    }
    throw new ApiError(res.status, errMsg, code);
  }

  return (json ?? ({} as Record<string, unknown>)) as T;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      sp.set(k, String(v));
    }
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export const api = {
  // Auth
  getSession(): Promise<AuthSession> {
    return request<AuthSession>('/api/auth/session');
  },
  setup(input: {
    username: string;
    password: string;
    timezone?: string;
    defaultCurrency?: string;
  }): Promise<{ ok: true; username: string }> {
    return request('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  login(input: { username: string; password: string }): Promise<{ ok: true; username: string }> {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  logout(): Promise<{ ok: true }> {
    return request('/api/auth/logout', { method: 'POST' });
  },

  // Dashboard
  getDashboard(): Promise<DashboardDto> {
    return request<DashboardDto>('/api/dashboard');
  },

  // Subscriptions
  listSubscriptions(params?: {
    status?: SubscriptionStatus | '';
    category?: string;
    q?: string;
  }): Promise<{ items: SubscriptionDto[]; total: number }> {
    return request(`/api/subscriptions${buildQuery(params ?? {})}`);
  },
  getSubscription(id: string): Promise<{ subscription: SubscriptionDto; payments: PaymentRecord[] }> {
    return request(`/api/subscriptions/${encodeURIComponent(id)}`);
  },
  createSubscription(input: SubscriptionInput): Promise<{ subscription: SubscriptionDto }> {
    return request('/api/subscriptions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateSubscription(
    id: string,
    input: Partial<SubscriptionInput>,
  ): Promise<{ subscription: SubscriptionDto }> {
    return request(`/api/subscriptions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  deleteSubscription(id: string): Promise<{ ok: true; id: string }> {
    return request(`/api/subscriptions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  renewSubscription(
    id: string,
    input: RenewInput = {},
  ): Promise<{ subscription: SubscriptionDto; payment: PaymentRecord }> {
    return request(`/api/subscriptions/${encodeURIComponent(id)}/renew`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  acknowledgeOverdue(id: string): Promise<{ subscription: SubscriptionDto }> {
    return request(`/api/subscriptions/${encodeURIComponent(id)}/acknowledge`, {
      method: 'POST',
    });
  },
  testSubscriptionNotify(id: string): Promise<{
    ok: boolean;
    results: Array<{
      channelId: ChannelId;
      status: 'sent' | 'failed';
      error?: string;
      responseExcerpt?: string;
    }>;
  }> {
    return request(`/api/subscriptions/${encodeURIComponent(id)}/test-notify`, {
      method: 'POST',
    });
  },
  listPayments(id: string): Promise<{ items: PaymentRecord[] }> {
    return request(`/api/subscriptions/${encodeURIComponent(id)}/payments`);
  },
  deletePayment(id: string, paymentId: string): Promise<{ ok: true; id: string }> {
    return request(
      `/api/subscriptions/${encodeURIComponent(id)}/payments/${encodeURIComponent(paymentId)}`,
      { method: 'DELETE' },
    );
  },

  // Settings
  getSettings(): Promise<SettingsDto> {
    return request('/api/settings');
  },
  updateSettings(input: {
    adminUsername?: string;
    currentPassword?: string;
    newPassword?: string;
    timezone?: string;
    digestHour?: number | null;
    defaultCurrency?: string;
  }): Promise<{ settings: SettingsDto; passwordChanged: boolean }> {
    return request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(input),
    });
  },
  rotateThirdPartyToken(): Promise<{ token: string; hasThirdPartyToken: true }> {
    return request('/api/settings/third-party-token', { method: 'POST' });
  },

  // Channels
  listChannels(): Promise<{ items: ChannelDto[] }> {
    return request('/api/channels');
  },
  updateChannel(
    id: ChannelId,
    input: {
      enabled: boolean;
      config: Record<string, unknown>;
      clearSecrets?: string[];
    },
  ): Promise<{ channel: ChannelDto }> {
    return request(`/api/channels/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },
  testChannel(
    id: ChannelId,
    input?: {
      enabled?: boolean;
      config?: Record<string, unknown>;
      clearSecrets?: string[];
    },
  ): Promise<ChannelTestResult> {
    return request(`/api/channels/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: input ? JSON.stringify(input) : undefined,
    });
  },

  // Logs
  listDeliveryLogs(params?: {
    limit?: number;
    before?: string;
  }): Promise<{ items: DeliveryLogDto[]; nextBefore: string | null; hasMore: boolean }> {
    return request(`/api/logs/deliveries${buildQuery(params ?? {})}`);
  },
  listSchedulerRuns(params?: {
    limit?: number;
    before?: string;
  }): Promise<{ items: SchedulerRunDto[]; nextBefore: string | null; hasMore: boolean }> {
    return request(`/api/logs/scheduler${buildQuery(params ?? {})}`);
  },

  // Backup & Restore
  exportBackup(includeChannelSecrets = false): Promise<BackupPayload> {
    return request(`/api/backup?includeChannelSecrets=${includeChannelSecrets ? '1' : '0'}`);
  },
  restoreBackup(input: {
    backup: unknown;
    mode: 'merge' | 'replace';
    allowEmpty?: boolean;
  }): Promise<{
    ok: true;
    mode: 'merge' | 'replace';
    restored: { subscriptions: number; payments: number; channels: number };
  }> {
    return request('/api/restore', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
};
