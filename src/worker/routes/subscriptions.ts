import { Hono } from 'hono';
import {
  MAX_INTERVAL_VALUE,
  MAX_RENEW_CYCLES,
  MIN_INTERVAL_VALUE,
  SUPPORTED_CURRENCIES,
  deriveNextReminderDate,
  diffCalendarDays,
  isSupportedLunarYmd,
  isSupportedSolarYmd,
  isValidYmd,
  localNoonIsoForYmd,
  normalizeBillingSchedule,
  normalizeReminderOffsets,
  reanchorNextBillingDate,
  renewSubscription,
  solarToLunar,
  todayYmd,
  validateOverdueRepeatHours,
} from '../../domain/index';
import type {
  CalendarType,
  IntervalUnit,
  PaymentRecord,
  RenewalPolicy,
  Subscription,
  SubscriptionStatus,
} from '../../domain/types';
import type { AppEnv } from '../env';
import { requireAuth } from '../auth/middleware';
import {
  acknowledgeSubscription,
  createSubscription,
  deletePaymentById,
  deleteSubscription,
  getAppSettings,
  getSubscriptionById,
  insertDeliveryLog,
  listChannels,
  listPaymentsBySubscription,
  listSubscriptions,
  renewSubscriptionInDb,
  updateSubscription,
} from '../db/repositories';
import { jsonBodyError, readJsonObject } from '../http';
import { dispatchNotification } from '../notify/dispatch';
import { buildSubscriptionNotificationMessage } from '../scheduler';

export interface SubscriptionDto extends Subscription {
  daysRemaining: number;
  nextReminderDate: string | null;
  lunarNextBillingDate: string | null;
}

export function toSubscriptionDto(sub: Subscription, today: string): SubscriptionDto {
  let daysRemaining = 0;
  try {
    daysRemaining = diffCalendarDays(today, sub.nextBillingDate);
  } catch {
    // Corrupted legacy dates must not crash list/detail endpoints.
    daysRemaining = 0;
  }
  let nextReminderDate: string | null = null;
  try {
    nextReminderDate = deriveNextReminderDate(sub, today);
  } catch {
    nextReminderDate = null;
  }
  let lunarNextBillingDate: string | null = null;
  if (sub.calendarType === 'lunar') {
    try {
      lunarNextBillingDate = solarToLunar(sub.nextBillingDate)?.fullStr ?? null;
    } catch {
      lunarNextBillingDate = null;
    }
  }
  return {
    ...sub,
    daysRemaining,
    nextReminderDate,
    lunarNextBillingDate,
  };
}

function parseStrictBoolean(
  value: unknown,
  fieldName: string,
  fallback: boolean,
): { ok: true; value: boolean } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: fallback };
  if (typeof value !== 'boolean') {
    return { ok: false, error: `${fieldName} must be a boolean` };
  }
  return { ok: true, value };
}

function validateScheduleDates(
  calendarType: CalendarType,
  nextBillingDate: string,
  startDate: string | null,
): string | null {
  const isSupported = calendarType === 'lunar' ? isSupportedLunarYmd : isSupportedSolarYmd;
  if (!isSupported(nextBillingDate)) {
    return calendarType === 'lunar'
      ? 'nextBillingDate must be a solar date supported by the lunar calendar (1900-01-31 to 2100-12-31)'
      : 'nextBillingDate must be between 1900-01-01 and 2100-12-31';
  }
  if (startDate !== null && !isSupported(startDate)) {
    return calendarType === 'lunar'
      ? 'startDate must be a solar date supported by the lunar calendar (1900-01-31 to 2100-12-31)'
      : 'startDate must be between 1900-01-01 and 2100-12-31';
  }
  return null;
}

function parseStatus(value: unknown): SubscriptionStatus | null {
  if (value === 'active' || value === 'paused' || value === 'canceled') return value;
  return null;
}

function parseRenewalPolicy(value: unknown): RenewalPolicy | null {
  if (value === 'auto_advance' || value === 'manual_renew' || value === 'reset_on_pay') return value;
  return null;
}

function parseCalendarType(value: unknown): CalendarType | null {
  if (value === 'solar' || value === 'lunar') return value;
  return null;
}

function parseIntervalUnit(value: unknown): IntervalUnit | null {
  if (value === 'day' || value === 'month' || value === 'year') return value;
  return null;
}

function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new RangeError('amount must be null or a non-negative finite number');
  }
  return num;
}

function parseCurrency(value: unknown, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') throw new RangeError('currency must be a string');
  const code = value.trim().toUpperCase();
  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(code)) {
    throw new RangeError(`Unsupported currency: ${code}`);
  }
  return code;
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  let out = '';
  let bytes = 0;
  for (const ch of input) {
    const size = new TextEncoder().encode(ch).length;
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

export const subscriptionRoutes = new Hono<AppEnv>();
subscriptionRoutes.use('*', requireAuth);

subscriptionRoutes.get('/', async (c) => {
  const statusParam = c.req.query('status');
  const categoryParam = c.req.query('category');
  const qParam = c.req.query('q');
  // D1 caps LIKE patterns at 50 bytes; keep room for the two '%' wildcards and truncate on a UTF-8
  // code-point boundary instead of letting production D1 reject long searches (local SQLite does not).
  const q = qParam ? truncateUtf8Bytes(qParam, 48) : qParam;

  let statusFilter: SubscriptionStatus | undefined;
  if (statusParam && statusParam !== 'all') {
    const parsed = parseStatus(statusParam);
    if (!parsed) {
      return c.json({ error: `Invalid status filter: ${statusParam}`, code: 'VALIDATION_ERROR' }, 400);
    }
    statusFilter = parsed;
  }

  const [settings, rows] = await Promise.all([
    getAppSettings(c.env.DB),
    listSubscriptions(c.env.DB, {
      status: statusFilter,
      category: categoryParam,
      q,
    }),
  ]);

  const today = todayYmd(new Date(), settings.timezone);
  const items = rows.map((sub) => toSubscriptionDto(sub, today));
  const statusOrder: Record<SubscriptionStatus, number> = { active: 0, paused: 1, canceled: 2 };
  items.sort((a, b) => {
    const sDiff = statusOrder[a.status] - statusOrder[b.status];
    if (sDiff !== 0) return sDiff;
    return a.daysRemaining - b.daysRemaining;
  });

  return c.json({ items, total: items.length });
});

subscriptionRoutes.post('/', async (c) => {
  const parsed = await readJsonObject(c);
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body;

  const settings = await getAppSettings(c.env.DB);
  const nowIso = new Date().toISOString();
  const today = todayYmd(new Date(), settings.timezone);

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 120) {
    return c.json({ error: 'Subscription name is required (max 120 chars)', code: 'VALIDATION_ERROR' }, 400);
  }

  let category = '';
  if (body.category !== undefined) {
    if (typeof body.category !== 'string') {
      return c.json({ error: 'category must be a string', code: 'VALIDATION_ERROR' }, 400);
    }
    category = body.category.trim();
    if (category.length > 60) {
      return c.json({ error: 'category must be at most 60 characters', code: 'VALIDATION_ERROR' }, 400);
    }
  }
  const status = body.status === undefined ? 'active' : parseStatus(body.status);
  if (!status) {
    return c.json({ error: 'Invalid status', code: 'VALIDATION_ERROR' }, 400);
  }

  const renewalPolicy =
    body.renewalPolicy === undefined ? 'manual_renew' : parseRenewalPolicy(body.renewalPolicy);
  if (!renewalPolicy) {
    return c.json({ error: 'Invalid renewalPolicy', code: 'VALIDATION_ERROR' }, 400);
  }

  const calendarType =
    body.calendarType === undefined ? 'solar' : parseCalendarType(body.calendarType);
  if (!calendarType) {
    return c.json({ error: 'Invalid calendarType', code: 'VALIDATION_ERROR' }, 400);
  }

  const intervalValue = body.intervalValue === undefined ? 1 : Number(body.intervalValue);
  const intervalUnit =
    body.intervalUnit === undefined ? 'month' : parseIntervalUnit(body.intervalUnit);
  if (
    !Number.isInteger(intervalValue) ||
    intervalValue < MIN_INTERVAL_VALUE ||
    intervalValue > MAX_INTERVAL_VALUE ||
    !intervalUnit
  ) {
    return c.json({ error: 'Invalid billing interval', code: 'VALIDATION_ERROR' }, 400);
  }

  const endOfMonthParsed = parseStrictBoolean(body.endOfMonth, 'endOfMonth', false);
  if (!endOfMonthParsed.ok) {
    return c.json({ error: endOfMonthParsed.error, code: 'VALIDATION_ERROR' }, 400);
  }
  const recordInitialPaymentParsed = parseStrictBoolean(
    body.recordInitialPayment,
    'recordInitialPayment',
    false,
  );
  if (!recordInitialPaymentParsed.ok) {
    return c.json({ error: recordInitialPaymentParsed.error, code: 'VALIDATION_ERROR' }, 400);
  }

  const schedule = normalizeBillingSchedule({
    calendarType,
    intervalValue,
    intervalUnit,
    endOfMonth: endOfMonthParsed.value,
  });

  const nextBillingDate = typeof body.nextBillingDate === 'string' ? body.nextBillingDate.trim() : '';
  if (!isValidYmd(nextBillingDate)) {
    return c.json({ error: 'nextBillingDate must be a valid YYYY-MM-DD date', code: 'VALIDATION_ERROR' }, 400);
  }

  let startDate: string | null = null;
  if (body.startDate !== undefined && body.startDate !== null && body.startDate !== '') {
    if (typeof body.startDate !== 'string' || !isValidYmd(body.startDate.trim())) {
      return c.json({ error: 'startDate must be null or a valid YYYY-MM-DD date', code: 'VALIDATION_ERROR' }, 400);
    }
    startDate = body.startDate.trim();
  }

  const dateRangeError = validateScheduleDates(calendarType, nextBillingDate, startDate);
  if (dateRangeError) {
    return c.json({ error: dateRangeError, code: 'VALIDATION_ERROR' }, 400);
  }

  let amount: number | null = null;
  let currency = settings.defaultCurrency;
  let reminderOffsetsDays: number[] = [7, 3, 1, 0];
  let overdueRepeatHours: number | null = null;
  try {
    amount = parseAmount(body.amount);
    currency = parseCurrency(body.currency, settings.defaultCurrency);
    if (body.reminderOffsetsDays !== undefined) {
      reminderOffsetsDays = normalizeReminderOffsets(body.reminderOffsetsDays);
    }
    if (body.overdueRepeatHours !== undefined) {
      overdueRepeatHours = validateOverdueRepeatHours(body.overdueRepeatHours);
    }
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err), code: 'VALIDATION_ERROR' }, 400);
  }

  let notes = '';
  if (body.notes !== undefined) {
    if (typeof body.notes !== 'string') {
      return c.json({ error: 'notes must be a string', code: 'VALIDATION_ERROR' }, 400);
    }
    if (body.notes.length > 2000) {
      return c.json({ error: 'notes must be at most 2000 characters', code: 'VALIDATION_ERROR' }, 400);
    }
    notes = body.notes;
  }
  const sub: Subscription = {
    id: crypto.randomUUID(),
    name,
    category,
    status,
    renewalPolicy,
    calendarType: schedule.calendarType,
    intervalValue: schedule.intervalValue,
    intervalUnit: schedule.intervalUnit,
    endOfMonth: schedule.endOfMonth,
    startDate,
    nextBillingDate,
    amount,
    currency,
    reminderOffsetsDays,
    overdueRepeatHours,
    overdueAcknowledgedAt: null,
    notes,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  let initialPayment: PaymentRecord | undefined;
  if (recordInitialPaymentParsed.value) {
    initialPayment = {
      id: crypto.randomUUID(),
      subscriptionId: sub.id,
      paidAt: nowIso,
      amount: sub.amount,
      currency: sub.currency,
      kind: 'initial',
      periodStart: sub.startDate ?? today,
      periodEnd: sub.nextBillingDate,
      note: 'Initial billing cycle',
      createdAt: nowIso,
    };
  }

  await createSubscription(c.env.DB, sub, initialPayment);
  return c.json({ subscription: toSubscriptionDto(sub, today) }, 201);
});

subscriptionRoutes.get('/:id', async (c) => {
  const id = c.req.param('id');
  const [settings, sub, payments] = await Promise.all([
    getAppSettings(c.env.DB),
    getSubscriptionById(c.env.DB, id),
    listPaymentsBySubscription(c.env.DB, id),
  ]);
  if (!sub) {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }
  const today = todayYmd(new Date(), settings.timezone);
  return c.json({ subscription: toSubscriptionDto(sub, today), payments });
});

subscriptionRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = await getSubscriptionById(c.env.DB, id);
  if (!existing) {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }

  const parsed = await readJsonObject(c);
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body;

  const settings = await getAppSettings(c.env.DB);
  const nowIso = new Date().toISOString();
  const today = todayYmd(new Date(), settings.timezone);

  let name = existing.name;
  if (body.name !== undefined) {
    if (typeof body.name !== 'string') {
      return c.json({ error: 'Subscription name must be a string', code: 'VALIDATION_ERROR' }, 400);
    }
    const trimmedName = body.name.trim();
    if (trimmedName.length === 0 || trimmedName.length > 120) {
      return c.json(
        { error: 'Subscription name must be between 1 and 120 characters', code: 'VALIDATION_ERROR' },
        400,
      );
    }
    name = trimmedName;
  }

  let category = existing.category;
  if (body.category !== undefined) {
    if (typeof body.category !== 'string') {
      return c.json({ error: 'category must be a string', code: 'VALIDATION_ERROR' }, 400);
    }
    const trimmedCategory = body.category.trim();
    if (trimmedCategory.length > 60) {
      return c.json({ error: 'category must be at most 60 characters', code: 'VALIDATION_ERROR' }, 400);
    }
    category = trimmedCategory;
  }

  const status = body.status !== undefined ? parseStatus(body.status) : existing.status;
  if (!status) {
    return c.json({ error: 'Invalid status', code: 'VALIDATION_ERROR' }, 400);
  }

  const renewalPolicy =
    body.renewalPolicy !== undefined ? parseRenewalPolicy(body.renewalPolicy) : existing.renewalPolicy;
  if (!renewalPolicy) {
    return c.json({ error: 'Invalid renewalPolicy', code: 'VALIDATION_ERROR' }, 400);
  }

  const calendarType =
    body.calendarType !== undefined ? parseCalendarType(body.calendarType) : existing.calendarType;
  if (!calendarType) {
    return c.json({ error: 'Invalid calendarType', code: 'VALIDATION_ERROR' }, 400);
  }

  const intervalValue =
    body.intervalValue !== undefined ? Number(body.intervalValue) : existing.intervalValue;
  const intervalUnit =
    body.intervalUnit !== undefined ? parseIntervalUnit(body.intervalUnit) : existing.intervalUnit;
  if (
    !Number.isInteger(intervalValue) ||
    intervalValue < MIN_INTERVAL_VALUE ||
    intervalValue > MAX_INTERVAL_VALUE ||
    !intervalUnit
  ) {
    return c.json({ error: 'Invalid billing interval', code: 'VALIDATION_ERROR' }, 400);
  }

  const endOfMonthParsed = parseStrictBoolean(
    body.endOfMonth,
    'endOfMonth',
    existing.endOfMonth,
  );
  if (!endOfMonthParsed.ok) {
    return c.json({ error: endOfMonthParsed.error, code: 'VALIDATION_ERROR' }, 400);
  }
  const schedule = normalizeBillingSchedule({
    calendarType,
    intervalValue,
    intervalUnit,
    endOfMonth: endOfMonthParsed.value,
  });

  let nextBillingDate = existing.nextBillingDate;
  if (body.nextBillingDate !== undefined) {
    if (typeof body.nextBillingDate !== 'string' || !isValidYmd(body.nextBillingDate.trim())) {
      return c.json({ error: 'nextBillingDate must be a valid YYYY-MM-DD date', code: 'VALIDATION_ERROR' }, 400);
    }
    nextBillingDate = body.nextBillingDate.trim();
  }

  let startDate = existing.startDate;
  if (body.startDate !== undefined) {
    if (body.startDate === null || body.startDate === '') {
      startDate = null;
    } else if (typeof body.startDate === 'string' && isValidYmd(body.startDate.trim())) {
      startDate = body.startDate.trim();
    } else {
      return c.json({ error: 'startDate must be null or a valid YYYY-MM-DD date', code: 'VALIDATION_ERROR' }, 400);
    }
  }

  const dateFieldsTouched =
    body.nextBillingDate !== undefined ||
    body.startDate !== undefined ||
    body.calendarType !== undefined;
  if (dateFieldsTouched) {
    const dateRangeError = validateScheduleDates(calendarType, nextBillingDate, startDate);
    if (dateRangeError) {
      return c.json({ error: dateRangeError, code: 'VALIDATION_ERROR' }, 400);
    }
  }

  let amount = existing.amount;
  let currency = existing.currency;
  let reminderOffsetsDays = existing.reminderOffsetsDays;
  let overdueRepeatHours = existing.overdueRepeatHours;
  try {
    if (body.amount !== undefined) amount = parseAmount(body.amount);
    if (body.currency !== undefined) currency = parseCurrency(body.currency, existing.currency);
    if (body.reminderOffsetsDays !== undefined) {
      reminderOffsetsDays = normalizeReminderOffsets(body.reminderOffsetsDays);
    }
    if (body.overdueRepeatHours !== undefined) {
      overdueRepeatHours = validateOverdueRepeatHours(body.overdueRepeatHours);
    }
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err), code: 'VALIDATION_ERROR' }, 400);
  }

  let notes = existing.notes;
  if (body.notes !== undefined) {
    if (typeof body.notes !== 'string') {
      return c.json({ error: 'notes must be a string', code: 'VALIDATION_ERROR' }, 400);
    }
    if (body.notes.length > 2000) {
      return c.json({ error: 'notes must be at most 2000 characters', code: 'VALIDATION_ERROR' }, 400);
    }
    notes = body.notes;
  }

  // F-02: resuming/re-activating an auto_advance subscription (or switching an active subscription
  // to auto_advance) must not let the scheduler backfill auto payments for periods during which
  // auto-advance was not in effect. Re-anchor the overdue nextBillingDate to the first scheduled
  // cycle on/after today WITHOUT creating payments. Manual policies are untouched: resuming a
  // paused manual subscription keeps its overdue date so the user can still renew it explicitly.
  const autoAdvanceActiveNow = status === 'active' && renewalPolicy === 'auto_advance';
  const autoAdvanceWasActive =
    existing.status === 'active' && existing.renewalPolicy === 'auto_advance';
  const autoAdvanceActivated = autoAdvanceActiveNow && !autoAdvanceWasActive;
  if (autoAdvanceActivated) {
    let overdue = false;
    try {
      overdue = diffCalendarDays(today, nextBillingDate) < 0;
    } catch {
      overdue = false;
    }
    // Only re-anchor when the stored date itself is valid; legacy out-of-range dates are left
    // untouched (the scheduler isolates per-subscription errors safely).
    if (overdue && validateScheduleDates(schedule.calendarType, nextBillingDate, startDate) === null) {
      try {
        const reanchoredDate = reanchorNextBillingDate(nextBillingDate, schedule, today);
        const rangeError = validateScheduleDates(schedule.calendarType, reanchoredDate, startDate);
        if (rangeError) {
          return c.json(
            {
              error: `Re-anchored nextBillingDate is outside the supported range: ${rangeError}`,
              code: 'VALIDATION_ERROR',
            },
            400,
          );
        }
        if (reanchoredDate !== nextBillingDate) {
          nextBillingDate = reanchoredDate;
        }
      } catch (err) {
        return c.json(
          {
            error: err instanceof Error ? err.message : 'Unable to re-anchor nextBillingDate',
            code: 'VALIDATION_ERROR',
          },
          400,
        );
      }
    }
  }

  const billingDateChanged = nextBillingDate !== existing.nextBillingDate;
  const updated: Subscription = {
    ...existing,
    name,
    category,
    status,
    renewalPolicy,
    calendarType: schedule.calendarType,
    intervalValue: schedule.intervalValue,
    intervalUnit: schedule.intervalUnit,
    endOfMonth: schedule.endOfMonth,
    startDate,
    nextBillingDate,
    amount,
    currency,
    reminderOffsetsDays,
    overdueRepeatHours,
    overdueAcknowledgedAt: billingDateChanged ? null : existing.overdueAcknowledgedAt,
    notes,
    updatedAt: nowIso,
  };

  const saved = await updateSubscription(c.env.DB, updated, existing.updatedAt);
  if (!saved) {
    return c.json(
      {
        error: 'Subscription was modified by another request. Refresh and try again.',
        code: 'CONFLICT',
      },
      409,
    );
  }
  return c.json({ subscription: toSubscriptionDto(updated, today) });
});

subscriptionRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const deleted = await deleteSubscription(c.env.DB, id);
  if (!deleted) {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }
  return c.json({ ok: true, id });
});

subscriptionRoutes.post('/:id/renew', async (c) => {
  const id = c.req.param('id');
  const existing = await getSubscriptionById(c.env.DB, id);
  if (!existing) {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }
  if (existing.status !== 'active') {
    return c.json(
      {
        error: `Cannot renew a ${existing.status} subscription; resume it to active first`,
        code: 'SUBSCRIPTION_NOT_ACTIVE',
      },
      409,
    );
  }

  const parsed = await readJsonObject(c, { allowEmpty: true });
  if (!parsed.ok) return jsonBodyError(c, parsed);
  const body = parsed.body;

  const settings = await getAppSettings(c.env.DB);
  const now = new Date();
  const nowIso = now.toISOString();
  const today = todayYmd(now, settings.timezone);

  const paidAtYmd =
    typeof body.paidAt === 'string' && body.paidAt.trim() ? body.paidAt.trim() : today;
  if (!isValidYmd(paidAtYmd)) {
    return c.json({ error: 'paidAt must be a valid YYYY-MM-DD date', code: 'VALIDATION_ERROR' }, 400);
  }
  if (!isSupportedSolarYmd(paidAtYmd)) {
    return c.json(
      { error: 'paidAt must be between 1900-01-01 and 2100-12-31', code: 'VALIDATION_ERROR' },
      400,
    );
  }
  if (diffCalendarDays(today, paidAtYmd) > 0) {
    return c.json(
      { error: 'paidAt cannot be in the future (relative to the configured timezone)', code: 'VALIDATION_ERROR' },
      400,
    );
  }

  const cycles = body.cycles === undefined ? 1 : Number(body.cycles);
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > MAX_RENEW_CYCLES) {
    return c.json(
      { error: `cycles must be an integer between 1 and ${MAX_RENEW_CYCLES}`, code: 'VALIDATION_ERROR' },
      400,
    );
  }

  let amountOverride: number | null | undefined = undefined;
  try {
    if (body.amount !== undefined) {
      amountOverride = parseAmount(body.amount);
    }
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err), code: 'VALIDATION_ERROR' }, 400);
  }

  const note = typeof body.note === 'string' ? body.note.slice(0, 500) : '';
  let renewal;
  try {
    renewal = renewSubscription(existing, {
      paidAtYmd,
      amount: amountOverride,
      cycles,
      note,
    });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err), code: 'VALIDATION_ERROR' }, 400);
  }
  if (!isSupportedSolarYmd(renewal.nextBillingDate)) {
    return c.json(
      {
        error: 'Renewal would move nextBillingDate outside the supported range (1900-01-01 to 2100-12-31)',
        code: 'VALIDATION_ERROR',
      },
      400,
    );
  }

  const payment: PaymentRecord = {
    id: crypto.randomUUID(),
    subscriptionId: existing.id,
    // Persist the user-supplied paid date as local noon in the configured timezone so the stored
    // timestamp maps back to the same local calendar date (and therefore the same spend month).
    paidAt: localNoonIsoForYmd(paidAtYmd, settings.timezone),
    amount: renewal.payment.amount,
    currency: renewal.payment.currency,
    kind: 'manual',
    periodStart: renewal.payment.periodStart,
    periodEnd: renewal.payment.periodEnd,
    note: renewal.payment.note,
    createdAt: nowIso,
  };

  const result = await renewSubscriptionInDb(
    c.env.DB,
    existing.id,
    existing.nextBillingDate,
    renewal.nextBillingDate,
    nowIso,
    payment,
  );
  if (result.status === 'not_found') {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }
  if (result.status === 'not_active') {
    return c.json(
      {
        error: 'Cannot renew a subscription that is no longer active',
        code: 'SUBSCRIPTION_NOT_ACTIVE',
      },
      409,
    );
  }
  if (result.status === 'conflict') {
    return c.json(
      {
        error: 'Subscription was modified concurrently; reload and retry the renewal',
        code: 'CONFLICT',
      },
      409,
    );
  }

  return c.json({
    subscription: toSubscriptionDto(result.subscription, today),
    payment,
  });
});

subscriptionRoutes.post('/:id/acknowledge', async (c) => {
  const id = c.req.param('id');
  const settings = await getAppSettings(c.env.DB);
  const now = new Date();
  const updated = await acknowledgeSubscription(c.env.DB, id, now.toISOString());
  if (!updated) {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }
  const today = todayYmd(now, settings.timezone);
  return c.json({ subscription: toSubscriptionDto(updated, today) });
});

subscriptionRoutes.post('/:id/test-notify', async (c) => {
  const id = c.req.param('id');
  const [settings, sub, channels] = await Promise.all([
    getAppSettings(c.env.DB),
    getSubscriptionById(c.env.DB, id),
    listChannels(c.env.DB),
  ]);
  if (!sub) {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }

  const now = new Date();
  const today = todayYmd(now, settings.timezone);
  const daysRemaining = diffCalendarDays(today, sub.nextBillingDate);
  const message = buildSubscriptionNotificationMessage(sub, daysRemaining, undefined, {
    timezone: settings.timezone,
    sentAt: now.toISOString(),
  });
  const results = await dispatchNotification(channels, message);

  const nowIso = now.toISOString();
  for (const res of results) {
    await insertDeliveryLog(c.env.DB, {
      id: crypto.randomUUID(),
      runId: null,
      subscriptionId: sub.id,
      ruleKey: 'manual_test',
      channelId: res.channelId,
      status: res.status,
      errorMessage: res.error ?? '',
      responseExcerpt: res.responseExcerpt ?? '',
      createdAt: nowIso,
    });
  }

  return c.json({
    ok: results.some((r) => r.status === 'sent'),
    results,
  });
});

subscriptionRoutes.get('/:id/payments', async (c) => {
  const id = c.req.param('id');
  const sub = await getSubscriptionById(c.env.DB, id);
  if (!sub) {
    return c.json({ error: 'Subscription not found', code: 'NOT_FOUND' }, 404);
  }
  const items = await listPaymentsBySubscription(c.env.DB, id);
  return c.json({ items });
});

subscriptionRoutes.delete('/:id/payments/:paymentId', async (c) => {
  const id = c.req.param('id');
  const paymentId = c.req.param('paymentId');
  const deleted = await deletePaymentById(c.env.DB, id, paymentId);
  if (!deleted) {
    return c.json({ error: 'Payment record not found', code: 'NOT_FOUND' }, 404);
  }
  return c.json({ ok: true, id: paymentId });
});
