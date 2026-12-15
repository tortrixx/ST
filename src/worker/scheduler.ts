import {
  catchUpAutoAdvance,
  diffCalendarDays,
  evaluateSubscriptionReminders,
  localHourInTimezone,
  solarToLunar,
  todayYmd,
} from '../domain/index';
import type { ReminderCandidate, Subscription } from '../domain/types';
import {
  applyAutoAdvanceInDb,
  getAppSettings,
  getSubscriptionById,
  insertDedupeKey,
  insertDeliveryLog,
  insertSchedulerRun,
  isDedupeActive,
  listActiveSubscriptions,
  listChannels,
  pruneOldLogsAndDedupe,
  type SchedulerRunRecord,
} from './db/repositories';
import type { Bindings } from './env';
import { ensureBootstrapFromEnv } from './auth/middleware';
import type { NotificationMessage } from './notify/channel';
import { dispatchNotification } from './notify/dispatch';

export function buildSubscriptionNotificationMessage(
  sub: Subscription,
  daysRemaining: number,
  candidate?: ReminderCandidate,
  options?: { timezone?: string; sentAt?: string },
): NotificationMessage {
  let statusLine: string;
  if (daysRemaining > 0) {
    statusLine = `Due in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'} (${sub.nextBillingDate})`;
  } else if (daysRemaining === 0) {
    statusLine = `Due today (${sub.nextBillingDate})`;
  } else {
    const overdueDays = Math.abs(daysRemaining);
    statusLine = `Overdue by ${overdueDays} day${overdueDays === 1 ? '' : 's'} (was due ${sub.nextBillingDate})`;
  }

  const amountStr =
    sub.amount !== null && Number.isFinite(sub.amount)
      ? `${sub.amount} ${sub.currency}`
      : `No amount (${sub.currency})`;

  const lines = [
    `Subscription: ${sub.name}`,
    `Status: ${statusLine}`,
    `Amount: ${amountStr}`,
    `Policy: ${sub.renewalPolicy}`,
  ];

  if (sub.category) {
    lines.push(`Category: ${sub.category}`);
  }

  if (sub.calendarType === 'lunar') {
    const lunar = solarToLunar(sub.nextBillingDate);
    if (lunar) {
      lines.push(`Lunar Date: ${lunar.fullStr}`);
    }
  }

  if (sub.notes) {
    lines.push(`Notes: ${sub.notes}`);
  }

  const titlePrefix =
    candidate?.kind === 'overdue' || daysRemaining < 0
      ? '[Overdue]'
      : daysRemaining === 0
        ? '[Due Today]'
        : '[Upcoming]';

  return {
    title: `${titlePrefix} ${sub.name}`,
    body: lines.join('\n'),
    metadata: {
      subscriptionId: sub.id,
      name: sub.name,
      nextBillingDate: sub.nextBillingDate,
      daysRemaining,
      amount: sub.amount,
      currency: sub.currency,
      category: sub.category,
      renewalPolicy: sub.renewalPolicy,
      calendarType: sub.calendarType,
      intervalValue: sub.intervalValue,
      intervalUnit: sub.intervalUnit,
      notes: sub.notes,
      ruleKey: candidate?.ruleKey ?? 'manual_test',
      ...(options?.timezone ? { timezone: options.timezone } : {}),
      ...(options?.sentAt ? { sentAt: options.sentAt } : {}),
    },
  };
}

export async function runScheduler(
  env: Bindings,
  now = new Date(),
): Promise<SchedulerRunRecord> {
  const runId = crypto.randomUUID();
  const startedAt = now.toISOString();

  let timezone = 'Asia/Shanghai';
  let localHour = 0;
  let inWindow = false;
  let checkedCount = 0;
  let matchedCount = 0;
  let dedupedCount = 0;
  let sentCount = 0;
  let autoRenewedCount = 0;

  try {
    await ensureBootstrapFromEnv(env, startedAt);
    const settings = await getAppSettings(env.DB);
    timezone = settings.timezone;
    const today = todayYmd(now, timezone);
    localHour = localHourInTimezone(now, timezone);
    // Offset reminders fire on the first run at/after digestHour for that local date (dedupe keys
    // prevent repeats), so the window stays open for the rest of the local day.
    inWindow = settings.digestHour === null || localHour >= settings.digestHour;

    const [activeSubs, channels] = await Promise.all([
      listActiveSubscriptions(env.DB),
      listChannels(env.DB),
    ]);

    checkedCount = activeSubs.length;

    // F-01: isolate every subscription so one corrupted/invalid record (e.g. a lunar auto_advance
    // subscription whose date is outside the supported 1900-2100 range) cannot abort the whole run
    // and starve all other subscriptions.
    const subErrors: string[] = [];
    for (const rawSub of activeSubs) {
      try {
        let sub = rawSub;
        const initialDaysRemaining = diffCalendarDays(today, sub.nextBillingDate);

        // Due day (daysRemaining === 0) is NOT auto-advanced yet so offset=0 reminder can fire.
        if (sub.renewalPolicy === 'auto_advance' && initialDaysRemaining < 0) {
          const catchUp = catchUpAutoAdvance(sub, today);
          if (catchUp.advancedCycles > 0) {
            const advanced = await applyAutoAdvanceInDb(
              env.DB,
              sub.id,
              sub.nextBillingDate,
              catchUp.nextBillingDate,
              startedAt,
              catchUp.autoPayments,
              timezone,
            );
            if (advanced) {
              sub = {
                ...sub,
                nextBillingDate: catchUp.nextBillingDate,
                overdueAcknowledgedAt: catchUp.overdueAcknowledgedAt,
              };
              autoRenewedCount += 1;
            } else {
              // F-03: another writer (concurrent scheduler run, user renewal/edit) changed the
              // subscription first. Never insert payments for the losing state; reload and evaluate
              // reminders against the fresh state instead.
              const refreshed = await getSubscriptionById(env.DB, sub.id);
              if (!refreshed || refreshed.status !== 'active' || refreshed.renewalPolicy !== 'auto_advance') {
                continue;
              }
              sub = refreshed;
            }
          }
        }

        const evaluation = evaluateSubscriptionReminders({
          subscription: sub,
          today,
          localHour,
          digestHour: settings.digestHour,
          now,
        });

        for (const candidate of evaluation.candidates) {
          matchedCount += 1;

          const alreadyDeduped = await isDedupeActive(env.DB, candidate.dedupeKey, startedAt);
          if (alreadyDeduped) {
            dedupedCount += 1;
            continue;
          }

          const message = buildSubscriptionNotificationMessage(
            sub,
            evaluation.daysRemaining,
            candidate,
            { timezone, sentAt: startedAt },
          );
          const results = await dispatchNotification(channels, message);

          let candidateSentSuccess = 0;
          const logTime = now.toISOString();

          for (const res of results) {
            if (res.status === 'sent') {
              candidateSentSuccess += 1;
              sentCount += 1;
            }
            await insertDeliveryLog(env.DB, {
              id: crypto.randomUUID(),
              runId,
              subscriptionId: sub.id,
              ruleKey: candidate.ruleKey,
              channelId: res.channelId,
              status: res.status,
              errorMessage: res.error ?? '',
              responseExcerpt: res.responseExcerpt ?? '',
              createdAt: logTime,
            });
          }

          // Persist dedupe key ONLY if >= 1 enabled channel succeeded
          if (candidateSentSuccess > 0) {
            const ttlHours =
              candidate.kind === 'overdue'
                ? Math.max(48, (sub.overdueRepeatHours ?? 24) * 2)
                : 48;
            const expiresAt = new Date(now.getTime() + ttlHours * 3_600_000).toISOString();
            await insertDedupeKey(env.DB, candidate.dedupeKey, startedAt, expiresAt);
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`Scheduler: skipping subscription ${rawSub.id} after error:`, err);
        subErrors.push(`${rawSub.id}: ${message}`);
      }
    }

    const finishedAt = now.toISOString();
    const runRecord: SchedulerRunRecord = {
      id: runId,
      startedAt,
      finishedAt,
      timezone,
      localHour,
      inWindow,
      checkedCount,
      matchedCount,
      dedupedCount,
      sentCount,
      autoRenewedCount,
      status: 'ok',
      reason:
        subErrors.length > 0
          ? `Skipped ${subErrors.length} subscription(s) with errors: ${subErrors.join('; ')}`.slice(0, 500)
          : '',
    };

    await insertSchedulerRun(env.DB, runRecord);
    await pruneOldLogsAndDedupe(env.DB, finishedAt);
    return runRecord;
  } catch (err) {
    const finishedAt = now.toISOString();
    const runRecord: SchedulerRunRecord = {
      id: runId,
      startedAt,
      finishedAt,
      timezone,
      localHour,
      inWindow,
      checkedCount,
      matchedCount,
      dedupedCount,
      sentCount,
      autoRenewedCount,
      status: 'error',
      reason: err instanceof Error ? err.message : String(err),
    };
    try {
      await insertSchedulerRun(env.DB, runRecord);
      await pruneOldLogsAndDedupe(env.DB, finishedAt);
    } catch {
      // Ignore secondary logging failure
    }
    return runRecord;
  }
}
