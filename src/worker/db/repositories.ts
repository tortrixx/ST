import {
  FALLBACK_EXCHANGE_RATES,
  SUPPORTED_CURRENCIES,
  isSupportedLunarYmd,
  isSupportedSolarYmd,
  isValidIsoTimestamp,
  isValidTimezone,
  isValidYmd,
  localNoonIsoForYmd,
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
import { isPlainObject } from '../http';
import {
  ALL_CHANNEL_IDS,
  CHANNEL_META,
  booleanConfigFields,
  isChannelId,
  mergeChannelConfig,
  stripChannelSecrets,
} from '../notify/channel';
import { validateExternalUrlAsync } from '../notify/ssrf';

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
  // Defensive coercion: corrupted legacy rows must never break list/dashboard responses.
  const status: SubscriptionStatus = ['active', 'paused', 'canceled'].includes(String(row.status))
    ? (row.status as SubscriptionStatus)
    : 'active';
  const renewalPolicy: RenewalPolicy = ['auto_advance', 'manual_renew', 'reset_on_pay'].includes(
    String(row.renewal_policy),
  )
    ? (row.renewal_policy as RenewalPolicy)
    : 'manual_renew';
  const calendarType: CalendarType = ['solar', 'lunar'].includes(String(row.calendar_type))
    ? (row.calendar_type as CalendarType)
    : 'solar';
  const intervalUnit: IntervalUnit = ['day', 'month', 'year'].includes(String(row.interval_unit))
    ? (row.interval_unit as IntervalUnit)
    : 'month';
  const rawIntervalValue = Number(row.interval_value);
  const intervalValue =
    Number.isInteger(rawIntervalValue) && rawIntervalValue >= 1 && rawIntervalValue <= 1000
      ? rawIntervalValue
      : 1;
  const currency =
    typeof row.currency === 'string' &&
    (SUPPORTED_CURRENCIES as readonly string[]).includes(row.currency.trim().toUpperCase())
      ? row.currency.trim().toUpperCase()
      : DEFAULT_CURRENCY;
  const amount =
    row.amount === null || row.amount === undefined
      ? null
      : Number.isFinite(Number(row.amount)) && Number(row.amount) >= 0
        ? Number(row.amount)
        : null;
  let overdueRepeatHours: number | null = null;
  if (row.overdue_repeat_hours !== null && row.overdue_repeat_hours !== undefined) {
    const hours = Number(row.overdue_repeat_hours);
    if (Number.isInteger(hours) && hours >= 1 && hours <= 168) overdueRepeatHours = hours;
  }
  return {
    id: typeof row.id === 'string' ? row.id : String(row.id ?? ''),
    name: typeof row.name === 'string' ? row.name : String(row.name ?? ''),
    category: typeof row.category === 'string' ? row.category : '',
    status,
    renewalPolicy,
    calendarType,
    intervalValue,
    intervalUnit,
    endOfMonth: Boolean(row.end_of_month),
    startDate: typeof row.start_date === 'string' ? row.start_date : null,
    nextBillingDate: typeof row.next_billing_date === 'string' ? row.next_billing_date : '',
    amount,
    currency,
    reminderOffsetsDays: offsets,
    overdueRepeatHours,
    overdueAcknowledgedAt: typeof row.overdue_acknowledged_at === 'string' ? row.overdue_acknowledged_at : null,
    notes: typeof row.notes === 'string' ? row.notes : '',
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
  };
}

function mapPaymentRow(row: RawPaymentRow): PaymentRecord {
  const kind: PaymentKind = ['initial', 'manual', 'auto'].includes(String(row.kind))
    ? (row.kind as PaymentKind)
    : 'manual';
  const currency =
    typeof row.currency === 'string' &&
    (SUPPORTED_CURRENCIES as readonly string[]).includes(row.currency.trim().toUpperCase())
      ? row.currency.trim().toUpperCase()
      : DEFAULT_CURRENCY;
  const amount =
    row.amount === null || row.amount === undefined
      ? null
      : Number.isFinite(Number(row.amount)) && Number(row.amount) >= 0
        ? Number(row.amount)
        : null;
  return {
    id: typeof row.id === 'string' ? row.id : String(row.id ?? ''),
    subscriptionId: typeof row.subscription_id === 'string' ? row.subscription_id : '',
    paidAt: typeof row.paid_at === 'string' ? row.paid_at : '',
    amount,
    currency,
    kind,
    periodStart: typeof row.period_start === 'string' ? row.period_start : '',
    periodEnd: typeof row.period_end === 'string' ? row.period_end : '',
    note: typeof row.note === 'string' ? row.note : '',
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
  };
}

function mapDeliveryLogRow(row: RawDeliveryLogRow): DeliveryLogRecord {
  return {
    id: typeof row.id === 'string' ? row.id : String(row.id ?? ''),
    runId: typeof row.run_id === 'string' ? row.run_id : null,
    subscriptionId: typeof row.subscription_id === 'string' ? row.subscription_id : null,
    ruleKey: typeof row.rule_key === 'string' ? row.rule_key : '',
    channelId: typeof row.channel_id === 'string' ? row.channel_id : '',
    status: row.status === 'failed' ? 'failed' : 'sent',
    errorMessage: typeof row.error_message === 'string' ? row.error_message : '',
    responseExcerpt: typeof row.response_excerpt === 'string' ? row.response_excerpt : '',
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
  };
}

function mapSchedulerRunRow(row: RawSchedulerRunRow): SchedulerRunRecord {
  const toCount = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    id: typeof row.id === 'string' ? row.id : String(row.id ?? ''),
    startedAt: typeof row.started_at === 'string' ? row.started_at : '',
    finishedAt: typeof row.finished_at === 'string' ? row.finished_at : '',
    timezone: typeof row.timezone === 'string' ? row.timezone : '',
    localHour: toCount(row.local_hour),
    inWindow: Boolean(row.in_window),
    checkedCount: toCount(row.checked_count),
    matchedCount: toCount(row.matched_count),
    dedupedCount: toCount(row.deduped_count),
    sentCount: toCount(row.sent_count),
    autoRenewedCount: toCount(row.auto_renewed_count),
    status: row.status === 'error' ? 'error' : 'ok',
    reason: typeof row.reason === 'string' ? row.reason : '',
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
    // Defensive coercion: corrupted rows with non-text values must not crash string methods downstream.
    map.set(String(row.key ?? ''), typeof row.value === 'string' ? row.value : String(row.value ?? ''));
  }
  return map;
}

/**
 * Setup is only considered complete when both the completion marker AND an admin password hash
 * exist. A `setup_completed='true'` row without a password hash (e.g. a partial write from an
 * interrupted legacy bootstrap) is treated as an incomplete setup everywhere so it can be repaired
 * instead of locking everyone out.
 */
export function isSetupComplete(map: Map<string, string>): boolean {
  return map.get('setup_completed') === 'true' && Boolean(map.get('admin_password_hash'));
}

export async function getAppSettings(db: D1Database): Promise<AppSettings> {
  const map = await getRawSettingsMap(db);
  const rawTimezone = map.get('timezone') ?? DEFAULT_TIMEZONE;
  const rawCurrency = (map.get('default_currency') ?? DEFAULT_CURRENCY).trim().toUpperCase();
  return {
    adminUsername: map.get('admin_username') ?? 'admin',
    // Defensive fallbacks so corrupted settings rows cannot 500 every dashboard/scheduler request.
    timezone: isValidTimezone(rawTimezone) ? rawTimezone : DEFAULT_TIMEZONE,
    digestHour: parseDigestHour(map.get('digest_hour')),
    defaultCurrency: (SUPPORTED_CURRENCIES as readonly string[]).includes(rawCurrency)
      ? rawCurrency
      : DEFAULT_CURRENCY,
    setupCompleted: isSetupComplete(map),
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

interface AtomicSetupParams {
  username: string;
  passwordHash: string;
  jwtSecret: string;
  timezone: string;
  digestHour: number | null;
  defaultCurrency: string;
  nowIso: string;
}

/**
 * Completes admin setup in a SINGLE D1 batch so credentials, defaults and the `setup_completed`
 * marker are written all-or-nothing. The `admin_password_hash` INSERT OR IGNORE acts as the atomic
 * claim: its `meta.changes` tells whether this call created the admin. Every other credential/setting
 * key uses INSERT OR IGNORE too, so a losing concurrent setup (or a bootstrap running against an
 * already-configured deployment) can never overwrite the winner's credentials, while a partial
 * state with missing keys gets repaired.
 */
async function atomicSetupBatch(db: D1Database, params: AtomicSetupParams): Promise<boolean> {
  // Repair a broken partial state: a password hash exists but `setup_completed` was never written
  // (e.g. an interrupted/legacy write). There is no usable account marker in that state, so let
  // this setup overwrite the orphaned credentials instead of locking the administrator out.
  const existing = await getRawSettingsMap(db);
  if (existing.has('admin_password_hash') && existing.get('setup_completed') !== 'true') {
    const upsert = db.prepare(
      'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    );
    const entries: Array<[string, string]> = [
      ['admin_password_hash', params.passwordHash],
      ['admin_username', params.username],
      ['jwt_secret', params.jwtSecret],
      ['timezone', params.timezone],
      ['digest_hour', params.digestHour === null ? 'null' : String(params.digestHour)],
      ['default_currency', params.defaultCurrency],
      ['setup_completed', 'true'],
    ];
    await db.batch(entries.map(([key, value]) => upsert.bind(key, value, params.nowIso)));
    return true;
  }

  const insertIgnore = db.prepare(
    'INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)',
  );
  const markComplete = db.prepare(
    "INSERT INTO app_settings (key, value, updated_at) VALUES ('setup_completed', 'true', ?) ON CONFLICT(key) DO UPDATE SET value = 'true', updated_at = excluded.updated_at",
  );

  const results = await db.batch([
    insertIgnore.bind('admin_password_hash', params.passwordHash, params.nowIso),
    insertIgnore.bind('admin_username', params.username, params.nowIso),
    insertIgnore.bind('jwt_secret', params.jwtSecret, params.nowIso),
    insertIgnore.bind('timezone', params.timezone, params.nowIso),
    insertIgnore.bind(
      'digest_hour',
      params.digestHour === null ? 'null' : String(params.digestHour),
      params.nowIso,
    ),
    insertIgnore.bind('default_currency', params.defaultCurrency, params.nowIso),
    markComplete.bind(params.nowIso),
  ]);

  return (results[0]?.meta?.changes ?? 0) > 0;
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
  return atomicSetupBatch(db, {
    username: params.username,
    passwordHash: params.passwordHash,
    jwtSecret: params.jwtSecret,
    timezone: DEFAULT_TIMEZONE,
    digestHour: 9,
    defaultCurrency: DEFAULT_CURRENCY,
    nowIso: params.nowIso,
  });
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
  return atomicSetupBatch(db, params);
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

export async function updateSubscription(
  db: D1Database,
  sub: Subscription,
  expectedUpdatedAt?: string,
): Promise<Subscription | null> {
  // Optimistic concurrency: when expectedUpdatedAt is supplied, the update only wins if the row is
  // still at that revision (null = another writer changed it; caller returns 409 and asks to retry).
  const sql = `UPDATE subscriptions SET
        name = ?, category = ?, status = ?, renewal_policy = ?, calendar_type = ?,
        interval_value = ?, interval_unit = ?, end_of_month = ?, start_date = ?,
        next_billing_date = ?, amount = ?, currency = ?, reminder_offsets_json = ?,
        overdue_repeat_hours = ?, overdue_acknowledged_at = ?, notes = ?, updated_at = ?
      WHERE id = ?${expectedUpdatedAt !== undefined ? ' AND updated_at = ?' : ''}`;
  const params: unknown[] = [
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
  ];
  if (expectedUpdatedAt !== undefined) params.push(expectedUpdatedAt);
  const res = await db.prepare(sql).bind(...params).run();
  if (expectedUpdatedAt !== undefined && (res.meta?.changes ?? 0) === 0) return null;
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

export type RenewInDbResult =
  | { status: 'ok'; subscription: Subscription }
  | { status: 'not_found' }
  | { status: 'not_active' }
  | { status: 'conflict' };

/**
 * Optimistic (CAS) renewal: advances `next_billing_date` only when the stored value still equals
 * `expectedNextBillingDate` and the subscription is still active. The payment record is inserted
 * ONLY if the conditional update won, so a concurrent renewal or edit cannot produce a phantom
 * payment/period pair.
 */
export async function renewSubscriptionInDb(
  db: D1Database,
  id: string,
  expectedNextBillingDate: string,
  nextBillingDate: string,
  updatedAt: string,
  payment: PaymentRecord,
): Promise<RenewInDbResult> {
  // One atomic batch: the CAS UPDATE and the payment INSERT both commit or neither does.
  // The payment is inserted via INSERT ... SELECT ... WHERE EXISTS, conditioned on the
  // subscription now carrying OUR new date + updated_at, so a losing CAS can never leave a
  // phantom payment behind.
  const updateStmt = db
    .prepare(
      "UPDATE subscriptions SET next_billing_date = ?, overdue_acknowledged_at = NULL, updated_at = ? WHERE id = ? AND next_billing_date = ? AND status = 'active'",
    )
    .bind(nextBillingDate, updatedAt, id, expectedNextBillingDate);
  const insertPaymentStmt = db
    .prepare(
      `INSERT INTO payment_records (
        id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM subscriptions
        WHERE id = ? AND next_billing_date = ? AND updated_at = ? AND status = 'active'
      )`,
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
      id,
      nextBillingDate,
      updatedAt,
    );
  const results = await db.batch([updateStmt, insertPaymentStmt]);

  if ((results[0]?.meta?.changes ?? 0) === 0) {
    // Same-millisecond double submit: the losing UPDATE can still see a winner row with our
    // next_billing_date + updated_at, so its conditional INSERT may fire. Compensate by deleting the
    // payment id generated for THIS call (unique) before reporting conflict.
    if ((results[1]?.meta?.changes ?? 0) > 0) {
      await db.prepare('DELETE FROM payment_records WHERE id = ?').bind(payment.id).run();
    }
    const current = await getSubscriptionById(db, id);
    if (!current) return { status: 'not_found' };
    if (current.status !== 'active') return { status: 'not_active' };
    return { status: 'conflict' };
  }

  const updated = await getSubscriptionById(db, id);
  if (!updated) return { status: 'not_found' };
  return { status: 'ok', subscription: updated };
}

/**
 * Optimistic (CAS) auto-advance catch-up: updates `next_billing_date` only when it still equals
 * `expectedNextBillingDate` (and the subscription is still an active auto_advance sub). Auto payment
 * records are inserted ONLY if the update won. Each auto payment's `paidAt` is stamped at local noon
 * of its own period start date (the due date of that cycle) so monthly/yearly spend analytics attribute
 * catch-up payments to the correct periods instead of the catch-up run date.
 */
export async function applyAutoAdvanceInDb(
  db: D1Database,
  subscriptionId: string,
  expectedNextBillingDate: string,
  nextBillingDate: string,
  nowIso: string,
  autoPayments: AutoAdvancePaymentDraft[],
  timezone: string = DEFAULT_TIMEZONE,
): Promise<boolean> {
  const updateStmt = db
    .prepare(
      "UPDATE subscriptions SET next_billing_date = ?, overdue_acknowledged_at = NULL, updated_at = ? WHERE id = ? AND next_billing_date = ? AND status = 'active' AND renewal_policy = 'auto_advance'",
    )
    .bind(nextBillingDate, nowIso, subscriptionId, expectedNextBillingDate);

  if (autoPayments.length === 0) {
    const res = await updateStmt.run();
    return (res.meta?.changes ?? 0) > 0;
  }

  // One atomic batch: the CAS UPDATE and every auto payment commit together. Each payment insert
  // only fires when the subscription now carries OUR new date + updated_at (the CAS won).
  const insertPaymentStmt = db.prepare(
    `INSERT OR IGNORE INTO payment_records (
      id, subscription_id, paid_at, amount, currency, kind, period_start, period_end, note, created_at
    )
    SELECT ?, ?, ?, ?, ?, 'auto', ?, ?, '', ?
    WHERE EXISTS (
      SELECT 1 FROM subscriptions
      WHERE id = ? AND next_billing_date = ? AND updated_at = ?
        AND status = 'active' AND renewal_policy = 'auto_advance'
    )`,
  );

  const paymentIds: string[] = [];
  const statements = autoPayments.map((draft) => {
    const paymentId = crypto.randomUUID();
    paymentIds.push(paymentId);
    return insertPaymentStmt.bind(
      paymentId,
      subscriptionId,
      localNoonIsoForYmd(draft.periodStart, timezone),
      draft.amount,
      draft.currency,
      draft.periodStart,
      draft.periodEnd,
      nowIso,
      subscriptionId,
      nextBillingDate,
      nowIso,
    );
  });
  const results = await db.batch([updateStmt, ...statements]);
  if ((results[0]?.meta?.changes ?? 0) > 0) return true;

  // Losing CAS (same-ms double submission / concurrent writer): remove any auto payments that the
  // conditional inserts may have created because a winner row matched our date + timestamp.
  const paymentChanges = results.slice(1).reduce((sum, r) => sum + (r?.meta?.changes ?? 0), 0);
  if (paymentChanges > 0) {
    for (const paymentId of paymentIds) {
      await db.prepare('DELETE FROM payment_records WHERE id = ?').bind(paymentId).run();
    }
  }
  return false;
}

export async function listPaymentsBySubscription(
  db: D1Database,
  subscriptionId: string,
): Promise<PaymentRecord[]> {
  const result = await db
    .prepare(
      'SELECT * FROM payment_records WHERE subscription_id = ? ORDER BY paid_at DESC, created_at DESC, id DESC',
    )
    .bind(subscriptionId)
    .all<RawPaymentRow>();
  return result.results.map(mapPaymentRow);
}

export async function listAllPayments(db: D1Database): Promise<PaymentRecord[]> {
  const result = await db
    .prepare('SELECT * FROM payment_records ORDER BY paid_at DESC, created_at DESC, id DESC')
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

export interface PaginationCursor {
  timestamp: string;
  id: string;
}

function encodePaginationCursor(timestamp: string, id: string): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ t: timestamp, i: id }));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Decodes the opaque `nextBefore` cursor produced by listDeliveryLogs/listSchedulerRuns. The cursor
 * encodes a composite (timestamp, id) keyset so rows sharing the same timestamp paginate without
 * duplicates or gaps. Legacy ISO-timestamp cursors are accepted for backwards compatibility
 * (equivalent to "strictly before that timestamp"). Returns null for malformed cursors.
 */
export function parsePaginationCursor(raw: string): PaginationCursor | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const padded = trimmed.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (trimmed.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { t?: unknown; i?: unknown };
    if (parsed && typeof parsed.t === 'string' && typeof parsed.i === 'string') {
      return { timestamp: parsed.t, id: parsed.i };
    }
  } catch {
    // Not an opaque composite cursor; fall through to legacy ISO timestamp handling.
  }
  if (isValidIsoTimestamp(trimmed)) {
    return { timestamp: trimmed, id: '' };
  }
  return null;
}

export async function getLatestSchedulerRun(db: D1Database): Promise<SchedulerRunRecord | null> {
  const row = await db
    .prepare('SELECT * FROM scheduler_runs ORDER BY started_at DESC, id DESC LIMIT 1')
    .first<RawSchedulerRunRow>();
  return row ? mapSchedulerRunRow(row) : null;
}

export async function listDeliveryLogs(
  db: D1Database,
  options: { limit?: number; before?: string | null } = {},
): Promise<PaginatedResult<DeliveryLogRecord>> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const fetchLimit = limit + 1;
  let rows: D1Result<RawDeliveryLogRow>;
  if (options.before) {
    const cursor = parsePaginationCursor(options.before);
    if (!cursor) throw new RangeError('Invalid pagination cursor');
    rows = await db
      .prepare(
        'SELECT * FROM delivery_logs WHERE (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?',
      )
      .bind(cursor.timestamp, cursor.timestamp, cursor.id, fetchLimit)
      .all<RawDeliveryLogRow>();
  } else {
    rows = await db
      .prepare('SELECT * FROM delivery_logs ORDER BY created_at DESC, id DESC LIMIT ?')
      .bind(fetchLimit)
      .all<RawDeliveryLogRow>();
  }

  const hasMore = rows.results.length > limit;
  const sliced = hasMore ? rows.results.slice(0, limit) : rows.results;
  const items = sliced.map(mapDeliveryLogRow);
  const last = items.length > 0 ? items[items.length - 1] : null;
  const nextBefore = hasMore && last ? encodePaginationCursor(last.createdAt, last.id) : null;
  return { items, nextBefore, hasMore };
}

export async function listSchedulerRuns(
  db: D1Database,
  options: { limit?: number; before?: string | null } = {},
): Promise<PaginatedResult<SchedulerRunRecord>> {
  const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
  const fetchLimit = limit + 1;
  let rows: D1Result<RawSchedulerRunRow>;
  if (options.before) {
    const cursor = parsePaginationCursor(options.before);
    if (!cursor) throw new RangeError('Invalid pagination cursor');
    rows = await db
      .prepare(
        'SELECT * FROM scheduler_runs WHERE (started_at < ? OR (started_at = ? AND id < ?)) ORDER BY started_at DESC, id DESC LIMIT ?',
      )
      .bind(cursor.timestamp, cursor.timestamp, cursor.id, fetchLimit)
      .all<RawSchedulerRunRow>();
  } else {
    rows = await db
      .prepare('SELECT * FROM scheduler_runs ORDER BY started_at DESC, id DESC LIMIT ?')
      .bind(fetchLimit)
      .all<RawSchedulerRunRow>();
  }

  const hasMore = rows.results.length > limit;
  const sliced = hasMore ? rows.results.slice(0, limit) : rows.results;
  const items = sliced.map(mapSchedulerRunRow);
  const last = items.length > 0 ? items[items.length - 1] : null;
  const nextBefore = hasMore && last ? encodePaginationCursor(last.startedAt, last.id) : null;
  return { items, nextBefore, hasMore };
}

export async function pruneOldLogsAndDedupe(db: D1Database, nowIso: string): Promise<void> {
  const nowMs = Date.parse(nowIso);
  const cutoffIso = new Date((Number.isNaN(nowMs) ? Date.now() : nowMs) - 30 * 86_400_000).toISOString();

  await db.batch([
    db.prepare('DELETE FROM reminder_dedupe WHERE expires_at < ?').bind(nowIso),
    db
      .prepare(
        'DELETE FROM delivery_logs WHERE created_at < ? OR id NOT IN (SELECT id FROM delivery_logs ORDER BY created_at DESC, id DESC LIMIT 1000)',
      )
      .bind(cutoffIso),
    db
      .prepare(
        'DELETE FROM scheduler_runs WHERE started_at < ? OR id NOT IN (SELECT id FROM scheduler_runs ORDER BY started_at DESC, id DESC LIMIT 500)',
      )
      .bind(cutoffIso),
  ]);
}

// Treat cached and remote values alike. Never replace defaults with unusable
// values or present an empty upstream result as a successful live refresh.
function normalizeRates(raw: unknown): Record<string, number> | null {
  if (!isPlainObject(raw)) return null;
  const rates = { ...FALLBACK_EXCHANGE_RATES.rates };
  let accepted = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (accepted >= 100) break;
    const currency = key.toUpperCase();
    if (!/^[A-Za-z]{3}$/.test(key) || currency === 'CNY') continue;
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      rates[currency] = value;
      accepted++;
    }
  }
  return accepted ? rates : null;
}

async function readRateResponse(res: Response): Promise<unknown> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let remaining = 262_144;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      remaining -= value.byteLength;
      if (remaining < 0) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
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
      cachedRates = normalizeRates(JSON.parse(cached.rates_json));
      if (cachedRates) {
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
    // Fixed trusted upstream, but still harden the outbound call: no redirect following, timeout,
    // response-size cap and strict key/value validation before caching.
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=CNY', {
      signal: AbortSignal.timeout(5_000),
      redirect: 'manual',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 200) {
      const json = await readRateResponse(res);
      const merged = isPlainObject(json) && (json.base === undefined || json.base === 'CNY')
        ? normalizeRates(json.rates)
        : null;
      if (merged) {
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

/** Thrown for user-supplied backup validation errors; restore routes map only these to 400. */
export class BackupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupValidationError';
  }
}

function requireBackupString(
  value: unknown,
  label: string,
  minLength: number,
  maxLength: number,
): string {
  if (typeof value !== 'string') {
    throw new BackupValidationError(`${label} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length < minLength || trimmed.length > maxLength) {
    throw new BackupValidationError(`${label} must be between ${minLength} and ${maxLength} characters`);
  }
  return trimmed;
}

function validateBackupSettings(raw: unknown): BackupPayload['settings'] {
  if (!isPlainObject(raw)) {
    throw new BackupValidationError('Backup settings must be an object');
  }
  const timezoneRaw = raw.timezone;
  if (typeof timezoneRaw !== 'string' || !isValidTimezone(timezoneRaw.trim())) {
    throw new BackupValidationError('Invalid timezone in backup settings');
  }
  const currencyRaw = raw.defaultCurrency;
  if (typeof currencyRaw !== 'string') {
    throw new BackupValidationError('Invalid defaultCurrency in backup settings');
  }
  const defaultCurrency = currencyRaw.trim().toUpperCase();
  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(defaultCurrency)) {
    throw new BackupValidationError(`Unsupported defaultCurrency in backup settings: ${currencyRaw}`);
  }
  const digestHour = raw.digestHour;
  if (
    digestHour !== null &&
    !(
      typeof digestHour === 'number' &&
      Number.isInteger(digestHour) &&
      digestHour >= 0 &&
      digestHour <= 23
    )
  ) {
    throw new BackupValidationError('Invalid digestHour in backup settings');
  }
  return { timezone: timezoneRaw.trim(), digestHour, defaultCurrency };
}

function resolveBackupCurrency(value: unknown, label: string, fallback: string): string {
  if (value === undefined || value === '') return fallback;
  if (value === null || typeof value !== 'string') {
    throw new BackupValidationError(`${label} must be a currency code string`);
  }
  const code = value.trim().toUpperCase();
  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(code)) {
    throw new BackupValidationError(`Unsupported currency in ${label}: ${value}`);
  }
  return code;
}

function resolveBackupAmount(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new BackupValidationError(`${label} must be a finite non-negative number or null`);
  }
  return value;
}

function resolveOptionalIso(value: unknown, label: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (!isValidIsoTimestamp(value)) {
    throw new BackupValidationError(`${label} must be an ISO 8601 timestamp`);
  }
  return value;
}

function validateBackupSubscriptions(raw: unknown, defaultCurrency: string, nowIso: string): Subscription[] {
  if (!Array.isArray(raw)) {
    throw new BackupValidationError('Backup must include subscriptions and payments arrays');
  }
  const seenIds = new Set<string>();
  const subscriptions: Subscription[] = [];

  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new BackupValidationError('Invalid subscription entry in backup');
    }
    const id = requireBackupString(item.id, 'subscription id', 1, 128);
    if (!/^[A-Za-z0-9_.:-]+$/.test(id)) {
      throw new BackupValidationError('subscription id may only contain letters, digits, _ . : -');
    }
    if (seenIds.has(id)) {
      throw new BackupValidationError(`Duplicate subscription id in backup: ${id}`);
    }
    seenIds.add(id);

    const name = requireBackupString(item.name, `subscription ${id} name`, 1, 120);

    let category = '';
    if (item.category !== undefined) {
      if (typeof item.category !== 'string') {
        throw new BackupValidationError(`subscription ${id} category must be a string`);
      }
      if (item.category.length > 60) {
        throw new BackupValidationError(`subscription ${id} category must be at most 60 characters`);
      }
      category = item.category;
    }

    let notes = '';
    if (item.notes !== undefined) {
      if (typeof item.notes !== 'string') {
        throw new BackupValidationError(`subscription ${id} notes must be a string`);
      }
      // Subscription notes are capped at 2000 everywhere (new writes, edits and restores), matching
      // the v4.0.0 backup format so legacy notes remain editable after a restore.
      if (item.notes.length > 2000) {
        throw new BackupValidationError(`subscription ${id} notes must be at most 2000 characters`);
      }
      notes = item.notes;
    }

    const status = item.status;
    if (status !== 'active' && status !== 'paused' && status !== 'canceled') {
      throw new BackupValidationError(`Invalid status in backup subscription ${id}`);
    }
    const renewalPolicy = item.renewalPolicy;
    if (
      renewalPolicy !== 'auto_advance' &&
      renewalPolicy !== 'manual_renew' &&
      renewalPolicy !== 'reset_on_pay'
    ) {
      throw new BackupValidationError(`Invalid renewalPolicy in backup subscription ${id}`);
    }
    const calendarType = item.calendarType;
    if (calendarType !== 'solar' && calendarType !== 'lunar') {
      throw new BackupValidationError(`Invalid calendarType in backup subscription ${id}`);
    }
    const intervalValue = item.intervalValue;
    if (
      typeof intervalValue !== 'number' ||
      !Number.isInteger(intervalValue) ||
      intervalValue < 1 ||
      intervalValue > 1000
    ) {
      throw new BackupValidationError(`Invalid intervalValue in backup subscription ${id}`);
    }
    const intervalUnit = item.intervalUnit;
    if (intervalUnit !== 'day' && intervalUnit !== 'month' && intervalUnit !== 'year') {
      throw new BackupValidationError(`Invalid intervalUnit in backup subscription ${id}`);
    }

    let endOfMonthRaw = false;
    if (item.endOfMonth !== undefined) {
      if (typeof item.endOfMonth !== 'boolean') {
        throw new BackupValidationError(`subscription ${id} endOfMonth must be a boolean`);
      }
      endOfMonthRaw = item.endOfMonth;
    }
    const endOfMonth = calendarType === 'solar' && intervalUnit === 'month' ? endOfMonthRaw : false;

    const isSupportedDate = calendarType === 'lunar' ? isSupportedLunarYmd : isSupportedSolarYmd;
    let startDate: string | null = null;
    if (item.startDate !== undefined && item.startDate !== null && item.startDate !== '') {
      if (typeof item.startDate !== 'string' || !isValidYmd(item.startDate)) {
        throw new BackupValidationError(`Invalid startDate in backup subscription ${id}`);
      }
      if (!isSupportedDate(item.startDate)) {
        throw new BackupValidationError(
          `startDate in backup subscription ${id} is outside the supported ${calendarType} date range (1900-2100)`,
        );
      }
      startDate = item.startDate;
    }
    if (typeof item.nextBillingDate !== 'string' || !isValidYmd(item.nextBillingDate)) {
      throw new BackupValidationError(`Invalid nextBillingDate in backup subscription ${id}`);
    }
    if (!isSupportedDate(item.nextBillingDate)) {
      throw new BackupValidationError(
        `nextBillingDate in backup subscription ${id} is outside the supported ${calendarType} date range (1900-2100)`,
      );
    }
    const nextBillingDate = item.nextBillingDate;

    const amount = resolveBackupAmount(item.amount, `subscription ${id} amount`);
    const currency = resolveBackupCurrency(
      item.currency,
      `subscription ${id} currency`,
      defaultCurrency,
    );

    let reminderOffsetsDays = [7, 3, 1, 0];
    if (item.reminderOffsetsDays !== undefined) {
      try {
        reminderOffsetsDays = normalizeReminderOffsets(item.reminderOffsetsDays);
      } catch (err) {
        throw new BackupValidationError(
          `Invalid reminderOffsetsDays in backup subscription ${id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    let overdueRepeatHours: number | null = null;
    if (item.overdueRepeatHours !== undefined && item.overdueRepeatHours !== null) {
      try {
        overdueRepeatHours = validateOverdueRepeatHours(item.overdueRepeatHours);
      } catch (err) {
        throw new BackupValidationError(
          `Invalid overdueRepeatHours in backup subscription ${id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    let overdueAcknowledgedAt: string | null = null;
    if (
      item.overdueAcknowledgedAt !== undefined &&
      item.overdueAcknowledgedAt !== null &&
      item.overdueAcknowledgedAt !== ''
    ) {
      if (!isValidIsoTimestamp(item.overdueAcknowledgedAt)) {
        throw new BackupValidationError(`Invalid overdueAcknowledgedAt in backup subscription ${id}`);
      }
      overdueAcknowledgedAt = item.overdueAcknowledgedAt;
    }

    const createdAt = resolveOptionalIso(
      item.createdAt,
      `subscription ${id} createdAt`,
      nowIso,
    );
    const updatedAt = resolveOptionalIso(
      item.updatedAt,
      `subscription ${id} updatedAt`,
      nowIso,
    );

    subscriptions.push({
      id,
      name,
      category,
      status,
      renewalPolicy,
      calendarType,
      intervalValue,
      intervalUnit,
      endOfMonth,
      startDate,
      nextBillingDate,
      amount,
      currency,
      reminderOffsetsDays,
      overdueRepeatHours,
      overdueAcknowledgedAt,
      notes,
      createdAt,
      updatedAt,
    });
  }

  return subscriptions;
}

function validateBackupPayments(
  raw: unknown,
  allowedSubIds: Set<string>,
  defaultCurrency: string,
  nowIso: string,
): PaymentRecord[] {
  if (!Array.isArray(raw)) {
    throw new BackupValidationError('Backup must include subscriptions and payments arrays');
  }
  const seenIds = new Set<string>();
  const payments: PaymentRecord[] = [];

  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new BackupValidationError('Invalid payment entry in backup');
    }
    const id = requireBackupString(item.id, 'payment id', 1, 128);
    if (!/^[A-Za-z0-9_.:-]+$/.test(id)) {
      throw new BackupValidationError('payment id may only contain letters, digits, _ . : -');
    }
    if (seenIds.has(id)) {
      throw new BackupValidationError(`Duplicate payment id in backup: ${id}`);
    }
    seenIds.add(id);

    const subscriptionId = requireBackupString(
      item.subscriptionId,
      `payment ${id} subscriptionId`,
      1,
      128,
    );
    if (!allowedSubIds.has(subscriptionId)) {
      throw new BackupValidationError(`Payment ${id} references missing subscription ${subscriptionId}`);
    }

    const paidAtRaw = item.paidAt;
    if (!isValidIsoTimestamp(paidAtRaw)) {
      throw new BackupValidationError(`Invalid paidAt timestamp in backup payment ${id}`);
    }
    if (typeof item.periodStart !== 'string' || !isValidYmd(item.periodStart)) {
      throw new BackupValidationError(`Invalid periodStart in backup payment ${id}`);
    }
    if (typeof item.periodEnd !== 'string' || !isValidYmd(item.periodEnd)) {
      throw new BackupValidationError(`Invalid periodEnd in backup payment ${id}`);
    }
    const kind = item.kind;
    if (kind !== 'initial' && kind !== 'manual' && kind !== 'auto') {
      throw new BackupValidationError(`Invalid payment kind in backup payment ${id}`);
    }
    const amount = resolveBackupAmount(item.amount, `payment ${id} amount`);
    const currency = resolveBackupCurrency(item.currency, `payment ${id} currency`, defaultCurrency);

    let note = '';
    if (item.note !== undefined) {
      if (typeof item.note !== 'string') {
        throw new BackupValidationError(`payment ${id} note must be a string`);
      }
      if (item.note.length > 500) {
        throw new BackupValidationError(`payment ${id} note must be at most 500 characters`);
      }
      note = item.note;
    }
    const createdAt = resolveOptionalIso(item.createdAt, `payment ${id} createdAt`, nowIso);

    payments.push({
      id,
      subscriptionId,
      paidAt: paidAtRaw,
      amount,
      currency,
      kind,
      periodStart: item.periodStart,
      periodEnd: item.periodEnd,
      note,
      createdAt,
    });
  }

  return payments;
}

async function validateBackupChannels(
  raw: unknown,
  mode: 'merge' | 'replace',
  existingChannelMap: Map<ChannelId, ChannelRow>,
  nowIso: string,
): Promise<Array<{ id: ChannelId; enabled: boolean; config: Record<string, unknown>; updatedAt: string }>> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new BackupValidationError('Backup channels must be an array');
  }
  const channels: Array<{
    id: ChannelId;
    enabled: boolean;
    config: Record<string, unknown>;
    updatedAt: string;
  }> = [];
  const seenChannelIds = new Set<ChannelId>();

  for (const item of raw) {
    if (!isPlainObject(item)) {
      throw new BackupValidationError('Invalid channel entry in backup');
    }
    const rawId = item.id;
    if (typeof rawId !== 'string' || !isChannelId(rawId)) {
      throw new BackupValidationError(`Invalid notification channel id in backup: ${String(rawId)}`);
    }
    const id = rawId;
    if (seenChannelIds.has(id)) {
      throw new BackupValidationError(`Duplicate notification channel id in backup: ${id}`);
    }
    seenChannelIds.add(id);

    let enabled = false;
    if (item.enabled !== undefined) {
      if (typeof item.enabled !== 'boolean') {
        throw new BackupValidationError(`channel ${id} enabled must be a boolean`);
      }
      enabled = item.enabled;
    }

    let configRaw: Record<string, unknown> = {};
    if (item.config !== undefined) {
      if (!isPlainObject(item.config)) {
        throw new BackupValidationError(`channel ${id} config must be an object`);
      }
      configRaw = item.config;
    }

    let updatedAt = nowIso;
    // Exported backups include never-configured channels with `updatedAt: null`.
    if (item.updatedAt !== undefined && item.updatedAt !== null && item.updatedAt !== '') {
      if (!isValidIsoTimestamp(item.updatedAt)) {
        throw new BackupValidationError(`channel ${id} updatedAt must be an ISO 8601 timestamp`);
      }
      updatedAt = item.updatedAt;
    }

    const prev = mode === 'merge' ? existingChannelMap.get(id)?.config ?? {} : {};
    const mergedConfig = mergeChannelConfig(id, configRaw, prev);

    for (const field of booleanConfigFields(id)) {
      const val = mergedConfig[field];
      if (val !== undefined && typeof val !== 'boolean') {
        throw new BackupValidationError(`channel ${id} config.${field} must be a boolean`);
      }
    }

    // Validate SSRF constraints on all URL-bearing fields before executing db.batch(...)
    const meta = CHANNEL_META[id];
    for (const urlField of meta.urlFields) {
      const val = mergedConfig[urlField];
      if (typeof val === 'string' && val.trim().length > 0) {
        await validateExternalUrlAsync(val, urlField);
      }
    }

    channels.push({ id, enabled, config: mergedConfig, updatedAt });
  }

  return channels;
}

export async function restoreBackupData(
  db: D1Database,
  backup: BackupPayload,
  mode: 'merge' | 'replace',
  allowEmpty = false,
  nowIso = new Date().toISOString(),
): Promise<{ subscriptions: number; payments: number; channels: number }> {
  if (!isPlainObject(backup)) {
    throw new BackupValidationError('Invalid backup payload');
  }
  const raw = backup as unknown as Record<string, unknown>;

  if (raw.version !== 4) {
    throw new BackupValidationError(`Unsupported backup version: ${String(raw.version)}`);
  }
  if (raw.exportedAt !== undefined && !isValidIsoTimestamp(raw.exportedAt)) {
    throw new BackupValidationError('Invalid exportedAt timestamp in backup');
  }

  const settings = validateBackupSettings(raw.settings);

  if (!Array.isArray(raw.subscriptions) || !Array.isArray(raw.payments)) {
    throw new BackupValidationError('Backup must include subscriptions and payments arrays');
  }
  if (mode === 'replace' && raw.subscriptions.length === 0 && allowEmpty !== true) {
    throw new BackupValidationError('Refusing empty replace restore without allowEmpty=true');
  }

  // Validate subscriptions & payments up front before executing db.batch
  const subscriptions = validateBackupSubscriptions(
    raw.subscriptions,
    settings.defaultCurrency,
    nowIso,
  );
  const subIds = new Set(subscriptions.map((s) => s.id));
  if (mode === 'merge') {
    // Merge restores may attach payments to subscriptions that already exist in the database.
    const existing = await db
      .prepare('SELECT id FROM subscriptions')
      .all<{ id: string }>();
    for (const row of existing.results) {
      if (typeof row.id === 'string') subIds.add(row.id);
    }
  }
  const payments = validateBackupPayments(
    raw.payments,
    subIds,
    settings.defaultCurrency,
    nowIso,
  );

  const existingChannels = await listChannels(db);
  const existingChannelMap = new Map(existingChannels.map((c) => [c.id, c]));
  const channels = await validateBackupChannels(raw.channels, mode, existingChannelMap, nowIso);

  const statements: D1PreparedStatement[] = [];

  if (mode === 'replace') {
    statements.push(db.prepare('DELETE FROM payment_records'));
    statements.push(db.prepare('DELETE FROM subscriptions'));
    statements.push(db.prepare('DELETE FROM notification_channels'));
    statements.push(db.prepare('DELETE FROM reminder_dedupe'));
  }

  const settingStmt = db.prepare(
    'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  );
  statements.push(settingStmt.bind('timezone', settings.timezone, nowIso));
  statements.push(settingStmt.bind('default_currency', settings.defaultCurrency, nowIso));
  statements.push(
    settingStmt.bind(
      'digest_hour',
      settings.digestHour === null ? 'null' : String(settings.digestHour),
      nowIso,
    ),
  );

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

  for (const sub of subscriptions) {
    statements.push(
      subUpsert.bind(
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

  for (const p of payments) {
    statements.push(
      paymentUpsert.bind(
        p.id,
        p.subscriptionId,
        p.paidAt,
        p.amount,
        p.currency,
        p.kind,
        p.periodStart,
        p.periodEnd,
        p.note,
        p.createdAt,
      ),
    );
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
  for (const ch of channels) {
    statements.push(
      channelUpsert.bind(ch.id, ch.enabled ? 1 : 0, JSON.stringify(ch.config), ch.updatedAt),
    );
    restoredChannels += 1;
  }

  if (statements.length > 0) {
    await db.batch(statements);
  }

  return {
    subscriptions: subscriptions.length,
    payments: payments.length,
    channels: restoredChannels,
  };
}
