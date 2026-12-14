import {
  FALLBACK_EXCHANGE_RATES,
  SUPPORTED_CURRENCIES,
  isValidTimezone,
  isValidYmd,
  normalizeReminderOffsets,
  validateOverdueRepeatHours,
} from '../../domain/index';
import type {
  AutoAdvancePaymentDraft,
  CalendarType,
  ChannelId,
  ExchangeRates,
  IntervalUnit,
  PaymentKind,
  PaymentRecord,
  RenewalPolicy,
  Subscription,
  SubscriptionStatus,
} from '../../domain/types';
import type { AppSettings } from '../env';
import {
  ALL_CHANNEL_IDS,
  CHANNEL_META,
  isChannelId,
  mergeChannelConfig,
  stripChannelSecrets,
} from '../notify/channel';
import { validateExternalUrl } from '../notify/ssrf';

export const DEFAULT_TIMEZONE = 'Asia/Shanghai';
export const DEFAULT_CURRENCY = 'CNY';

export interface DeliveryLogRecord {
  id: string;
  runId: string | null;
  subscriptionId: string | null;
  ruleKey: string;
  channelId: string;
  status: 'sent' | 'failed';
  errorMessage: string;
  responseExcerpt: string;
  createdAt: string;
}

export interface SchedulerRunRecord {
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
  status: 'ok' | 'error';
  reason: string;
}

export interface PaginatedResult<T> {
  items: T[];
  nextBefore: string | null;
  hasMore: boolean;
}

export interface ChannelRow {
  id: ChannelId;
  enabled: boolean;
  config: Record<string, unknown>;
  updatedAt: string | null;
}

export interface ExchangeRatesResult extends ExchangeRates {
  source: 'live' | 'cache' | 'fallback';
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

interface RawSubscriptionRow {
  id: string;
  name: string;
  category: string;
  status: SubscriptionStatus;
  renewal_policy: RenewalPolicy;
  calendar_type: CalendarType;
  interval_value: number;
  interval_unit: IntervalUnit;
  end_of_month: number;
  start_date: string | null;
  next_billing_date: string;
  amount: number | null;
  currency: string;
  reminder_offsets_json: string;
  overdue_repeat_hours: number | null;
  overdue_acknowledged_at: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}

interface RawPaymentRow {
  id: string;
  subscription_id: string;
  paid_at: string;
  amount: number | null;
  currency: string;
  kind: PaymentKind;
  period_start: string;
  period_end: string;
  note: string;
  created_at: string;
}

interface RawChannelRow {
  id: string;
  enabled: number;
  config_json: string;
  updated_at: string;
}

interface RawDeliveryLogRow {
  id: string;
  run_id: string | null;
  subscription_id: string | null;
  rule_key: string;
  channel_id: string;
  status: 'sent' | 'failed';
  error_message: string;
  response_excerpt: string;
  created_at: string;
}

interface RawSchedulerRunRow {
  id: string;
  started_at: string;
  finished_at: string;
  timezone: string;
  local_hour: number;
  in_window: number;
  checked_count: number;
  matched_count: number;
  deduped_count: number;
  sent_count: number;
  auto_renewed_count: number;
  status: 'ok' | 'error';
  reason: string;
}

function mapSubscriptionRow(row: RawSubscriptionRow): Subscription {
  let offsets: number[] = [7, 3, 1, 0];
  try {
    offsets = normalizeReminderOffsets(JSON.parse(row.reminder_offsets_json));
  } catch {
    offsets = [7, 3, 1, 0];
  }
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    status: row.status,
    renewalPolicy: row.renewal_policy,
    calendarType: row.calendar_type,
    intervalValue: row.interval_value,
    intervalUnit: row.interval_unit,
    endOfMonth: Boolean(row.end_of_month),
    startDate: row.start_date,
    nextBillingDate: row.next_billing_date,
    amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
    currency: row.currency,
    reminderOffsetsDays: offsets,
    overdueRepeatHours:
      row.overdue_repeat_hours === null || row.overdue_repeat_hours === undefined
        ? null
        : Number(row.overdue_repeat_hours),
    overdueAcknowledgedAt: row.overdue_acknowledged_at,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPaymentRow(row: RawPaymentRow): PaymentRecord {
  return {
    id: row.id,
    subscriptionId: row.subscription_id,
    paidAt: row.paid_at,
    amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
    currency: row.currency,
    kind: row.kind,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    note: row.note,
    createdAt: row.created_at,
  };
}

function mapDeliveryLogRow(row: RawDeliveryLogRow): DeliveryLogRecord {
  return {
    id: row.id,
    runId: row.run_id,
    subscriptionId: row.subscription_id,
    ruleKey: row.rule_key,
    channelId: row.channel_id,
    status: row.status,
    errorMessage: row.error_message,
    responseExcerpt: row.response_excerpt,
    createdAt: row.created_at,
  };
}

function mapSchedulerRunRow(row: RawSchedulerRunRow): SchedulerRunRecord {
  return {
    id: row.id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    timezone: row.timezone,
    localHour: Number(row.local_hour),
    inWindow: Boolean(row.in_window),
    checkedCount: Number(row.checked_count),
    matchedCount: Number(row.matched_count),
    dedupedCount: Number(row.deduped_count),
    sentCount: Number(row.sent_count),
    autoRenewedCount: Number(row.auto_renewed_count),
    status: row.status,
    reason: row.reason,
  };
}

function parseDigestHour(raw: string | undefined): number | null {
  if (!raw || raw === 'null') return null;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0 && n <= 23) return n;
  return null;
}

export async function getRawSettingsMap(db: D1Database): Promise<Map<string, string>> {
  const result = await db.prepare('SELECT key, value FROM app_settings').all<{ key: string; value: string }>();
  const map = new Map<string, string>();
  for (const row of result.results) {
    map.set(row.key, row.value);
  }
  return map;
}

export async function getAppSettings(db: D1Database): Promise<AppSettings> {
  const map = await getRawSettingsMap(db);
  return {
    adminUsername: map.get('admin_username') ?? 'admin',
    timezone: map.get('timezone') ?? DEFAULT_TIMEZONE,
    digestHour: parseDigestHour(map.get('digest_hour')),
    defaultCurrency: map.get('default_currency') ?? DEFAULT_CURRENCY,
    setupCompleted: map.get('setup_completed') === 'true',
    hasThirdPartyToken: Boolean(map.get('third_party_token_hash')),
  };
}

export async function upsertSettings(
  db: D1Database,
  entries: Array<[string, string]>,
  updatedAt: string,
): Promise<void> {
  if (entries.length === 0) return;
  const stmt = db.prepare(
    'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  );
  await db.batch(entries.map(([key, value]) => stmt.bind(key, value, updatedAt)));
}

export async function tryClaimSetupLock(db: D1Database, nowIso: string): Promise<boolean> {
  const res = await db
    .prepare("INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('setup_completed', 'true', ?)")
    .bind(nowIso)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function tryBootstrapAdmin(
  db: D1Database,
  params: {
    username: string;
    passwordHash: string;
    jwtSecret: string;
    nowIso: string;
  },
): Promise<boolean> {
  const claimed = await tryClaimSetupLock(db, params.nowIso);
  if (!claimed) return false;

  await upsertSettings(
    db,
    [
      ['admin_username', params.username],
      ['admin_password_hash', params.passwordHash],
      ['jwt_secret', params.jwtSecret],
      ['timezone', DEFAULT_TIMEZONE],
      ['digest_hour', '9'],
      ['default_currency', DEFAULT_CURRENCY],
    ],
    params.nowIso,
  );
  return true;
}

export async function completeAtomicSetup(
  db: D1Database,
  params: {
    username: string;
    passwordHash: string;
    jwtSecret: string;
    timezone: string;
    digestHour: number | null;
    defaultCurrency: string;
    nowIso: string;
  },
): Promise<boolean> {
  const claimed = await tryClaimSetupLock(db, params.nowIso);
  if (!claimed) return false;

  await upsertSettings(
    db,
    [
      ['admin_username', params.username],
      ['admin_password_hash', params.passwordHash],
      ['jwt_secret', params.jwtSecret],
      ['timezone', params.timezone],
      ['digest_hour', params.digestHour === null ? 'null' : String(params.digestHour)],
      ['default_currency', params.defaultCurrency],
    ],
    params.nowIso,
  );
  return true;
}

export async function listSubscriptions(
  db: D1Database,
  filters?: { status?: SubscriptionStatus; category?: string; q?: string },
): Promise<Subscription[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters?.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  if (filters?.category !== undefined && filters.category !== '') {
    clauses.push('category = ?');
    params.push(filters.category);
  }
  if (filters?.q && filters.q.trim() !== '') {
    const pattern = `%${filters.q.trim()}%`;
    clauses.push('(name LIKE ? OR category LIKE ? OR notes LIKE ?)');
    params.push(pattern, pattern, pattern);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `SELECT * FROM subscriptions ${whereSql} ORDER BY next_billing_date ASC, created_at ASC`;
  const result = await db.prepare(sql).bind(...params).all<RawSubscriptionRow>();
  return result.results.map(mapSubscriptionRow);
}

export async function listActiveSubscriptions(db: D1Database): Promise<Subscription[]> {
  return listSubscriptions(db, { status: 'active' });
}

export async function getSubscriptionById(db: D1Database, id: string): Promise<Subscription | null> {
  const row = await db.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first<RawSubscriptionRow>();
  return row ? mapSubscriptionRow(row) : null;
}

export async function createSubscription(
  db: D1Database,
  sub: Subscription,
  initialPayment?: PaymentRecord,
): Promise<Subscription> {
  const insertSub = db
    .prepare(
      `INSERT INTO subscriptions (
        id, name, category, status, renewal_policy, calendar_type, interval_value, interval_unit,
        end_of_month, start_date, next_billing_date, amount, currency, reminder_offsets_json,
        overdue_repeat_hours, overdue_acknowledged_at, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      sub.id,
      sub.name,
      sub.category,
      sub.status,
      sub.renewalPolicy,
      sub.calendarType,
      sub.intervalValue,
      sub.intervalUnit,
      sub.endOfMonth ? 1 : 0,
      sub.startDate,
      sub.nextBillingDate,
      sub.amount,
      sub.currency,
      JSON.stringify(sub.reminderOffsetsDays),
      sub.overdueRepeatHours,
      sub.overdueAcknowledgedAt,
      sub.notes,
      sub.createdAt,
      sub.updatedAt,
    );

  if (initialPayment) {
    const insertPayment = db
      .prepare(
        `INSERT INTO payment_records (
          id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        initialPayment.id,
        initialPayment.subscriptionId,
        initialPayment.paidAt,
        initialPayment.amount,
        initialPayment.currency,
        initialPayment.kind,
        initialPayment.periodStart,
        initialPayment.periodEnd,
        initialPayment.note,
        initialPayment.createdAt,
      );
    await db.batch([insertSub, insertPayment]);
  } else {
    await insertSub.run();
  }

  return sub;
}

export async function updateSubscription(db: D1Database, sub: Subscription): Promise<Subscription> {
  await db
    .prepare(
      `UPDATE subscriptions SET
        name = ?, category = ?, status = ?, renewal_policy = ?, calendar_type = ?,
        interval_value = ?, interval_unit = ?, end_of_month = ?, start_date = ?,
        next_billing_date = ?, amount = ?, currency = ?, reminder_offsets_json = ?,
        overdue_repeat_hours = ?, overdue_acknowledged_at = ?, notes = ?, updated_at = ?
      WHERE id = ?`,
    )
    .bind(
      sub.name,
      sub.category,
      sub.status,
      sub.renewalPolicy,
      sub.calendarType,
      sub.intervalValue,
      sub.intervalUnit,
      sub.endOfMonth ? 1 : 0,
      sub.startDate,
      sub.nextBillingDate,
      sub.amount,
      sub.currency,
      JSON.stringify(sub.reminderOffsetsDays),
      sub.overdueRepeatHours,
      sub.overdueAcknowledgedAt,
      sub.notes,
      sub.updatedAt,
      sub.id,
    )
    .run();
  return sub;
}

export async function deleteSubscription(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare('DELETE FROM subscriptions WHERE id = ?').bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function acknowledgeSubscription(
  db: D1Database,
  id: string,
  acknowledgedAt: string,
): Promise<Subscription | null> {
  const res = await db
    .prepare('UPDATE subscriptions SET overdue_acknowledged_at = ?, updated_at = ? WHERE id = ?')
    .bind(acknowledgedAt, acknowledgedAt, id)
    .run();
  if ((res.meta?.changes ?? 0) === 0) return null;
  return getSubscriptionById(db, id);
}

export async function renewSubscriptionInDb(
  db: D1Database,
  id: string,
  nextBillingDate: string,
  updatedAt: string,
  payment: PaymentRecord,
): Promise<Subscription | null> {
  const updateStmt = db
    .prepare(
      'UPDATE subscriptions SET next_billing_date = ?, overdue_acknowledged_at = NULL, updated_at = ? WHERE id = ?',
    )
    .bind(nextBillingDate, updatedAt, id);

  const insertPayment = db
    .prepare(
      `INSERT INTO payment_records (
        id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      payment.id,
      payment.subscriptionId,
      payment.paidAt,
      payment.amount,
      payment.currency,
      payment.kind,
      payment.periodStart,
      payment.periodEnd,
      payment.note,
      payment.createdAt,
    );

  await db.batch([updateStmt, insertPayment]);
  return getSubscriptionById(db, id);
}

export async function applyAutoAdvanceInDb(
  db: D1Database,
  subscriptionId: string,
  nextBillingDate: string,
  nowIso: string,
  autoPayments: AutoAdvancePaymentDraft[],
): Promise<void> {
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        'UPDATE subscriptions SET next_billing_date = ?, overdue_acknowledged_at = NULL, updated_at = ? WHERE id = ?',
      )
      .bind(nextBillingDate, nowIso, subscriptionId),
  ];

  const insertPaymentStmt = db.prepare(
    `INSERT OR IGNORE INTO payment_records (
      id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at
    ) VALUES (?, ?, ?, ?, ?, 'auto', ?, ?, '', ?)`,
  );

  for (const draft of autoPayments) {
    statements.push(
      insertPaymentStmt.bind(
        crypto.randomUUID(),
        subscriptionId,
        nowIso,
        draft.amount,
        draft.currency,
        draft.periodStart,
        draft.periodEnd,
        nowIso,
      ),
    );
  }

  await db.batch(statements);
}

export async function listPaymentsBySubscription(
  db: D1Database,
  subscriptionId: string,
): Promise<PaymentRecord[]> {
  const result = await db
    .prepare('SELECT * FROM payment_records WHERE subscription_id = ? ORDER BY paid_at DESC, created_at DESC')
    .bind(subscriptionId)
    .all<RawPaymentRow>();
  return result.results.map(mapPaymentRow);
}

export async function listAllPayments(db: D1Database): Promise<PaymentRecord[]> {
  const result = await db
    .prepare('SELECT * FROM payment_records ORDER BY paid_at DESC, created_at DESC')
    .all<RawPaymentRow>();
  return result.results.map(mapPaymentRow);
}

export async function deletePaymentById(
  db: D1Database,
  subscriptionId: string,
  paymentId: string,
): Promise<boolean> {
  const res = await db
    .prepare('DELETE FROM payment_records WHERE id = ? AND subscription_id = ?')
    .bind(paymentId, subscriptionId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function listChannels(db: D1Database): Promise<ChannelRow[]> {
  const result = await db.prepare('SELECT * FROM notification_channels').all<RawChannelRow>();
  const byId = new Map<ChannelId, ChannelRow>();

  for (const row of result.results) {
    if (!isChannelId(row.id)) continue;
    let parsed: Record<string, unknown> = {};
    try {
      const json = JSON.parse(row.config_json) as unknown;
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
    byId.set(row.id, {
      id: row.id,
      enabled: Boolean(row.enabled),
      config: { ...CHANNEL_META[row.id].defaults, ...parsed },
      updatedAt: row.updated_at,
    });
  }

  return ALL_CHANNEL_IDS.map(
    (id) =>
      byId.get(id) ?? {
        id,
        enabled: false,
        config: { ...CHANNEL_META[id].defaults },
        updatedAt: null,
      },
  );
}

export async function getChannel(db: D1Database, id: ChannelId): Promise<ChannelRow> {
  const row = await db
    .prepare('SELECT * FROM notification_channels WHERE id = ?')
    .bind(id)
    .first<RawChannelRow>();
  if (!row) {
    return {
      id,
      enabled: false,
      config: { ...CHANNEL_META[id].defaults },
      updatedAt: null,
    };
  }
  let parsed: Record<string, unknown> = {};
  try {
    const json = JSON.parse(row.config_json) as unknown;
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      parsed = json as Record<string, unknown>;
    }
  } catch {
    parsed = {};
  }
  return {
    id,
    enabled: Boolean(row.enabled),
    config: { ...CHANNEL_META[id].defaults, ...parsed },
    updatedAt: row.updated_at,
  };
}

export async function upsertChannel(
  db: D1Database,
  id: ChannelId,
  enabled: boolean,
  config: Record<string, unknown>,
  updatedAt: string,
): Promise<ChannelRow> {
  await db
    .prepare(
      `INSERT INTO notification_channels (id, enabled, config_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         config_json = excluded.config_json,
         updated_at = excluded.updated_at`,
    )
    .bind(id, enabled ? 1 : 0, JSON.stringify(config), updatedAt)
    .run();

  return { id, enabled, config, updatedAt };
}

export async function isDedupeActive(
  db: D1Database,
  dedupeKey: string,
  nowIso: string,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT dedupe_key FROM reminder_dedupe WHERE dedupe_key = ? AND expires_at > ?')
    .bind(dedupeKey, nowIso)
    .first<{ dedupe_key: string }>();
  return Boolean(row);
}

export async function insertDedupeKey(
  db: D1Database,
  dedupeKey: string,
  firedAt: string,
  expiresAt: string,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO reminder_dedupe (dedupe_key, fired_at, expires_at)
       VALUES (?, ?, ?)
       ON CONFLICT(dedupe_key) DO UPDATE SET
         fired_at = excluded.fired_at,
         expires_at = excluded.expires_at`,
    )
    .bind(dedupeKey, firedAt, expiresAt)
    .run();
}

export async function insertDeliveryLog(db: D1Database, log: DeliveryLogRecord): Promise<void> {
  await db
    .prepare(
      `INSERT INTO delivery_logs (
        id, run_id, subscription_id, rule_key, channel_id, status, error_message, response_excerpt, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      log.id,
      log.runId,
      log.subscriptionId,
      log.ruleKey,
      log.channelId,
      log.status,
      log.errorMessage,
      log.responseExcerpt,
      log.createdAt,
    )
    .run();
}

export async function insertSchedulerRun(db: D1Database, run: SchedulerRunRecord): Promise<void> {
  await db
    .prepare(
      `INSERT INTO scheduler_runs (
        id, started_at, finished_at, timezone, local_hour, in_window,
        checked_count, matched_count, deduped_count, sent_count, auto_renewed_count, status, reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      run.id,
      run.startedAt,
      run.finishedAt,
      run.timezone,
      run.localHour,
      run.inWindow ? 1 : 0,
      run.checkedCount,
      run.matchedCount,
      run.dedupedCount,
      run.sentCount,
      run.autoRenewedCount,
      run.status,
      run.reason,
    )
    .run();
}

export async function getLatestSchedulerRun(db: D1Database): Promise<SchedulerRunRecord | null> {
  const row = await db
    .prepare('SELECT * FROM scheduler_runs ORDER BY started_at DESC LIMIT 1')
    .first<RawSchedulerRunRow>();
  return row ? mapSchedulerRunRow(row) : null;
}

export async function listDeliveryLogs(
  db: D1Database,
  options: { limit?: number; before?: string | null } = {},
): Promise<PaginatedResult<DeliveryLogRecord>> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const fetchLimit = limit + 1;
  const rows = options.before
    ? await db
        .prepare('SELECT * FROM delivery_logs WHERE created_at < ? ORDER BY created_at DESC LIMIT ?')
        .bind(options.before, fetchLimit)
        .all<RawDeliveryLogRow>()
    : await db
        .prepare('SELECT * FROM delivery_logs ORDER BY created_at DESC LIMIT ?')
        .bind(fetchLimit)
        .all<RawDeliveryLogRow>();

  const hasMore = rows.results.length > limit;
  const sliced = hasMore ? rows.results.slice(0, limit) : rows.results;
  const items = sliced.map(mapDeliveryLogRow);
  const nextBefore = hasMore && items.length > 0 ? items[items.length - 1].createdAt : null;
  return { items, nextBefore, hasMore };
}

export async function listSchedulerRuns(
  db: D1Database,
  options: { limit?: number; before?: string | null } = {},
): Promise<PaginatedResult<SchedulerRunRecord>> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const fetchLimit = limit + 1;
  const rows = options.before
    ? await db
        .prepare('SELECT * FROM scheduler_runs WHERE started_at < ? ORDER BY started_at DESC LIMIT ?')
        .bind(options.before, fetchLimit)
        .all<RawSchedulerRunRow>()
    : await db
        .prepare('SELECT * FROM scheduler_runs ORDER BY started_at DESC LIMIT ?')
        .bind(fetchLimit)
        .all<RawSchedulerRunRow>();

  const hasMore = rows.results.length > limit;
  const sliced = hasMore ? rows.results.slice(0, limit) : rows.results;
  const items = sliced.map(mapSchedulerRunRow);
  const nextBefore = hasMore && items.length > 0 ? items[items.length - 1].startedAt : null;
  return { items, nextBefore, hasMore };
}

export async function pruneOldLogsAndDedupe(db: D1Database, nowIso: string): Promise<void> {
  const nowMs = Date.parse(nowIso);
  const cutoffIso = new Date((Number.isNaN(nowMs) ? Date.now() : nowMs) - 30 * 86_400_000).toISOString();

  await db.batch([
    db.prepare('DELETE FROM reminder_dedupe WHERE expires_at < ?').bind(nowIso),
    db
      .prepare(
        'DELETE FROM delivery_logs WHERE created_at < ? OR id NOT IN (SELECT id FROM delivery_logs ORDER BY created_at DESC LIMIT 1000)',
      )
      .bind(cutoffIso),
    db
      .prepare(
        'DELETE FROM scheduler_runs WHERE started_at < ? OR id NOT IN (SELECT id FROM scheduler_runs ORDER BY started_at DESC LIMIT 500)',
      )
      .bind(cutoffIso),
  ]);
}

export async function getExchangeRatesWithCache(
  db: D1Database,
  now = new Date(),
): Promise<ExchangeRatesResult> {
  const cached = await db
    .prepare("SELECT base_currency, rates_json, fetched_at FROM exchange_rates_cache WHERE base_currency = 'CNY'")
    .first<{ base_currency: string; rates_json: string; fetched_at: string }>();

  let cachedRates: Record<string, number> | null = null;
  if (cached) {
    try {
      const parsed = JSON.parse(cached.rates_json) as Record<string, number>;
      if (parsed && typeof parsed === 'object') {
        cachedRates = { ...FALLBACK_EXCHANGE_RATES.rates, ...parsed, CNY: 1 };
        const ageMs = now.getTime() - Date.parse(cached.fetched_at);
        if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 86_400_000) {
          return {
            base: 'CNY',
            rates: cachedRates,
            fetchedAt: cached.fetched_at,
            source: 'cache',
          };
        }
      }
    } catch {
      cachedRates = null;
    }
  }

  try {
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=CNY', {
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) {
      const json = (await res.json()) as { rates?: Record<string, number> };
      if (json && json.rates && typeof json.rates === 'object') {
        const merged: Record<string, number> = { ...FALLBACK_EXCHANGE_RATES.rates, CNY: 1 };
        for (const [k, v] of Object.entries(json.rates)) {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
            merged[k.toUpperCase()] = v;
          }
        }
        const fetchedAt = now.toISOString();
        await db
          .prepare(
            `INSERT INTO exchange_rates_cache (base_currency, rates_json, fetched_at)
             VALUES ('CNY', ?, ?)
             ON CONFLICT(base_currency) DO UPDATE SET
               rates_json = excluded.rates_json,
               fetched_at = excluded.fetched_at`,
          )
          .bind(JSON.stringify(merged), fetchedAt)
          .run();

        return {
          base: 'CNY',
          rates: merged,
          fetchedAt,
          source: 'live',
        };
      }
    }
  } catch {
    // Fall back to stale cache or hardcoded fallback rates
  }

  if (cached && cachedRates) {
    return {
      base: 'CNY',
      rates: cachedRates,
      fetchedAt: cached.fetched_at,
      source: 'cache',
    };
  }

  return {
    base: FALLBACK_EXCHANGE_RATES.base,
    rates: { ...FALLBACK_EXCHANGE_RATES.rates },
    fetchedAt: FALLBACK_EXCHANGE_RATES.fetchedAt,
    source: 'fallback',
  };
}

export async function exportBackupData(
  db: D1Database,
  includeChannelSecrets: boolean,
  nowIso = new Date().toISOString(),
): Promise<BackupPayload> {
  const [settings, subscriptions, payments, channels] = await Promise.all([
    getAppSettings(db),
    listSubscriptions(db),
    listAllPayments(db),
    listChannels(db),
  ]);

  return {
    version: 4,
    exportedAt: nowIso,
    settings: {
      timezone: settings.timezone,
      digestHour: settings.digestHour,
      defaultCurrency: settings.defaultCurrency,
    },
    subscriptions,
    payments,
    channels: channels.map((ch) => ({
      id: ch.id,
      enabled: ch.enabled,
      config: includeChannelSecrets ? ch.config : stripChannelSecrets(ch.id, ch.config),
      updatedAt: ch.updatedAt,
    })),
  };
}

export async function restoreBackupData(
  db: D1Database,
  backup: BackupPayload,
  mode: 'merge' | 'replace',
  allowEmpty = false,
  nowIso = new Date().toISOString(),
): Promise<{ subscriptions: number; payments: number; channels: number }> {
  if (!backup || typeof backup !== 'object') {
    throw new Error('Invalid backup payload');
  }
  if (!Array.isArray(backup.subscriptions) || !Array.isArray(backup.payments)) {
    throw new Error('Backup must include subscriptions and payments arrays');
  }
  if (mode === 'replace' && backup.subscriptions.length === 0 && !allowEmpty) {
    throw new Error('Refusing empty replace restore without allowEmpty=true');
  }

  // Validate subscriptions & payments up front before executing batch
  const subIds = new Set<string>();
  for (const sub of backup.subscriptions) {
    if (!sub.id || !sub.name || !isValidYmd(sub.nextBillingDate)) {
      throw new Error(`Invalid subscription in backup: ${sub?.id ?? 'unknown'}`);
    }
    if (sub.startDate !== null && sub.startDate !== undefined && !isValidYmd(sub.startDate)) {
      throw new Error(`Invalid startDate in backup subscription ${sub.id}`);
    }
    if (!['active', 'paused', 'canceled'].includes(sub.status)) {
      throw new Error(`Invalid status in backup subscription ${sub.id}`);
    }
    if (!['auto_advance', 'manual_renew', 'reset_on_pay'].includes(sub.renewalPolicy)) {
      throw new Error(`Invalid renewalPolicy in backup subscription ${sub.id}`);
    }
    if (!['solar', 'lunar'].includes(sub.calendarType)) {
      throw new Error(`Invalid calendarType in backup subscription ${sub.id}`);
    }
    if (!Number.isInteger(sub.intervalValue) || sub.intervalValue < 1 || sub.intervalValue > 1000) {
      throw new Error(`Invalid intervalValue in backup subscription ${sub.id}`);
    }
    if (!['day', 'month', 'year'].includes(sub.intervalUnit)) {
      throw new Error(`Invalid intervalUnit in backup subscription ${sub.id}`);
    }
    normalizeReminderOffsets(sub.reminderOffsetsDays ?? [7, 3, 1, 0]);
    validateOverdueRepeatHours(sub.overdueRepeatHours ?? null);
    subIds.add(sub.id);
  }

  for (const p of backup.payments) {
    if (!p.id || !p.subscriptionId || !isValidYmd(p.periodStart) || !isValidYmd(p.periodEnd)) {
      throw new Error(`Invalid payment record in backup: ${p?.id ?? 'unknown'}`);
    }
    if (!['initial', 'manual', 'auto'].includes(p.kind)) {
      throw new Error(`Invalid payment kind in backup: ${p.id}`);
    }
    if (mode === 'replace' && !subIds.has(p.subscriptionId)) {
      throw new Error(`Payment ${p.id} references missing subscription ${p.subscriptionId}`);
    }
  }

  const existingChannels = await listChannels(db);
  const existingChannelMap = new Map(existingChannels.map((c) => [c.id, c]));

  const statements: D1PreparedStatement[] = [];

  if (mode === 'replace') {
    statements.push(db.prepare('DELETE FROM payment_records'));
    statements.push(db.prepare('DELETE FROM subscriptions'));
    statements.push(db.prepare('DELETE FROM notification_channels'));
    statements.push(db.prepare('DELETE FROM reminder_dedupe'));
  }

  if (backup.settings) {
    const tz =
      typeof backup.settings.timezone === 'string' && isValidTimezone(backup.settings.timezone)
        ? backup.settings.timezone
        : DEFAULT_TIMEZONE;
    const currency =
      typeof backup.settings.defaultCurrency === 'string' &&
      (SUPPORTED_CURRENCIES as readonly string[]).includes(backup.settings.defaultCurrency.toUpperCase())
        ? backup.settings.defaultCurrency.toUpperCase()
        : DEFAULT_CURRENCY;
    const digestHour =
      backup.settings.digestHour === null ||
      (typeof backup.settings.digestHour === 'number' &&
        Number.isInteger(backup.settings.digestHour) &&
        backup.settings.digestHour >= 0 &&
        backup.settings.digestHour <= 23)
        ? backup.settings.digestHour
        : 9;

    const settingStmt = db.prepare(
      'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    );
    statements.push(settingStmt.bind('timezone', tz, nowIso));
    statements.push(settingStmt.bind('default_currency', currency, nowIso));
    statements.push(
      settingStmt.bind('digest_hour', digestHour === null ? 'null' : String(digestHour), nowIso),
    );
  }

  const subUpsert = db.prepare(
    `INSERT INTO subscriptions (
      id, name, category, status, renewal_policy, calendar_type, interval_value, interval_unit,
      end_of_month, start_date, next_billing_date, amount, currency, reminder_offsets_json,
      overdue_repeat_hours, overdue_acknowledged_at, notes, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      category = excluded.category,
      status = excluded.status,
      renewal_policy = excluded.renewal_policy,
      calendar_type = excluded.calendar_type,
      interval_value = excluded.interval_value,
      interval_unit = excluded.interval_unit,
      end_of_month = excluded.end_of_month,
      start_date = excluded.start_date,
      next_billing_date = excluded.next_billing_date,
      amount = excluded.amount,
      currency = excluded.currency,
      reminder_offsets_json = excluded.reminder_offsets_json,
      overdue_repeat_hours = excluded.overdue_repeat_hours,
      overdue_acknowledged_at = excluded.overdue_acknowledged_at,
      notes = excluded.notes,
      updated_at = excluded.updated_at`,
  );

  for (const sub of backup.subscriptions) {
    const offsets = normalizeReminderOffsets(sub.reminderOffsetsDays ?? [7, 3, 1, 0]);
    const eom = sub.calendarType === 'solar' && sub.intervalUnit === 'month' && Boolean(sub.endOfMonth);
    statements.push(
      subUpsert.bind(
        sub.id,
        sub.name,
        sub.category ?? '',
        sub.status,
        sub.renewalPolicy,
        sub.calendarType,
        sub.intervalValue,
        sub.intervalUnit,
        eom ? 1 : 0,
        sub.startDate ?? null,
        sub.nextBillingDate,
        sub.amount ?? null,
        (sub.currency || DEFAULT_CURRENCY).toUpperCase(),
        JSON.stringify(offsets),
        sub.overdueRepeatHours ?? null,
        sub.overdueAcknowledgedAt ?? null,
        sub.notes ?? '',
        sub.createdAt || nowIso,
        sub.updatedAt || nowIso,
      ),
    );
  }

  const paymentUpsert = db.prepare(
    `INSERT INTO payment_records (
      id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      paid_at = excluded.paid_at,
      amount = excluded.amount,
      currency = excluded.currency,
      kind = excluded.kind,
      period_start = excluded.period_start,
      period_end = excluded.period_end,
      note = excluded.note`,
  );

  for (const p of backup.payments) {
    statements.push(
      paymentUpsert.bind(
        p.id,
        p.subscriptionId,
        p.paidAt,
        p.amount ?? null,
        (p.currency || DEFAULT_CURRENCY).toUpperCase(),
        p.kind,
        p.periodStart,
        p.periodEnd,
        p.note ?? '',
        p.createdAt || nowIso,
      ),
    );
  }

  const channelsInput = Array.isArray(backup.channels) ? backup.channels : [];
  const preparedChannels: Array<{
    id: ChannelId;
    enabled: boolean;
    config: Record<string, unknown>;
    updatedAt: string;
  }> = [];

  for (const ch of channelsInput) {
    if (!ch || !isChannelId(ch.id)) continue;
    const prev = mode === 'merge' ? existingChannelMap.get(ch.id)?.config ?? {} : {};
    const mergedConfig = mergeChannelConfig(
      ch.id,
      (ch.config && typeof ch.config === 'object' ? ch.config : {}) as Record<string, unknown>,
      prev,
    );

    // Validate SSRF constraints on all URL-bearing fields before executing db.batch(...)
    const meta = CHANNEL_META[ch.id];
    for (const urlField of meta.urlFields) {
      const val = mergedConfig[urlField];
      if (typeof val === 'string' && val.trim().length > 0) {
        validateExternalUrl(val, urlField);
      }
    }

    preparedChannels.push({
      id: ch.id,
      enabled: Boolean(ch.enabled),
      config: mergedConfig,
      updatedAt: ch.updatedAt || nowIso,
    });
  }

  const channelUpsert = db.prepare(
    `INSERT INTO notification_channels (id, enabled, config_json, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       enabled = excluded.enabled,
       config_json = excluded.config_json,
       updated_at = excluded.updated_at`,
  );

  let restoredChannels = 0;
  for (const ch of preparedChannels) {
    statements.push(
      channelUpsert.bind(ch.id, ch.enabled ? 1 : 0, JSON.stringify(ch.config), ch.updatedAt),
    );
    restoredChannels += 1;
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  return {
    subscriptions: backup.subscriptions.length,
    payments: backup.payments.length,
    channels: restoredChannels,
  };
}
