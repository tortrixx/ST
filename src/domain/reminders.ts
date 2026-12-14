import { addDaysYmd, diffCalendarDays } from './time';
import type { ReminderCandidate, ReminderEvaluation, Subscription, YmdString } from './types';

export const DEFAULT_REMINDER_OFFSETS: readonly number[] = [7, 3, 1, 0];
export const MAX_REMINDER_OFFSETS = 10;
export const MAX_REMINDER_OFFSET_DAYS = 365;
export const MIN_OVERDUE_REPEAT_HOURS = 1;
export const MAX_OVERDUE_REPEAT_HOURS = 168;

export function normalizeReminderOffsets(input: unknown): number[] {
  if (!Array.isArray(input)) {
    throw new TypeError('reminderOffsetsDays must be an array of integers');
  }

  const unique = new Set<number>();
  for (const item of input) {
    if (
      typeof item !== 'number' ||
      !Number.isInteger(item) ||
      item < 0 ||
      item > MAX_REMINDER_OFFSET_DAYS
    ) {
      throw new RangeError(
        `Each reminder offset must be an integer between 0 and ${MAX_REMINDER_OFFSET_DAYS}: ${String(item)}`,
      );
    }
    unique.add(item);
  }

  if (unique.size > MAX_REMINDER_OFFSETS) {
    throw new RangeError(
      `At most ${MAX_REMINDER_OFFSETS} reminder offsets are allowed (got ${unique.size})`,
    );
  }

  return Array.from(unique).sort((a, b) => b - a);
}

export function validateOverdueRepeatHours(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_OVERDUE_REPEAT_HOURS ||
    value > MAX_OVERDUE_REPEAT_HOURS
  ) {
    throw new RangeError(
      `overdueRepeatHours must be null or an integer between ${MIN_OVERDUE_REPEAT_HOURS} and ${MAX_OVERDUE_REPEAT_HOURS}: ${String(value)}`,
    );
  }
  return value;
}

export interface EvaluateRemindersInput {
  subscription: Pick<
    Subscription,
    | 'id'
    | 'status'
    | 'nextBillingDate'
    | 'reminderOffsetsDays'
    | 'overdueRepeatHours'
    | 'overdueAcknowledgedAt'
  >;
  today: YmdString;
  localHour: number;
  digestHour: number | null;
  now: Date;
}

export function evaluateSubscriptionReminders(input: EvaluateRemindersInput): ReminderEvaluation {
  const { subscription, today, localHour, digestHour, now } = input;
  const daysRemaining = diffCalendarDays(today, subscription.nextBillingDate);

  if (subscription.status !== 'active') {
    return { daysRemaining, candidates: [] };
  }

  const candidates: ReminderCandidate[] = [];

  // Track 1: Daily offset reminders. The daily digest window opens at digestHour and stays open
  // for the rest of that local day (`localHour >= digestHour`), so a scheduler run that misses the
  // exact digest hour (e.g. failed delivery retried later, or a DST spring-forward skipping the
  // hour) still fires on the first run in/after the window. Dedupe keys prevent duplicate sends.
  // digestHour === null means every hour is eligible.
  const inDigestWindow = digestHour === null || localHour >= digestHour;
  if (inDigestWindow && subscription.reminderOffsetsDays.includes(daysRemaining)) {
    const ruleKey = `offset_${daysRemaining}`;
    candidates.push({
      kind: 'offset',
      offsetDays: daysRemaining,
      ruleKey,
      dedupeKey: `${subscription.id}:${ruleKey}:${subscription.nextBillingDate}`,
      daysRemaining,
    });
  }

  // Track 2: Hourly overdue repeat reminders (not gated by digestHour)
  if (
    daysRemaining < 0 &&
    subscription.overdueRepeatHours !== null &&
    subscription.overdueAcknowledgedAt === null
  ) {
    const epochHour = Math.floor(now.getTime() / 3_600_000);
    const bucket = Math.floor(epochHour / subscription.overdueRepeatHours);
    candidates.push({
      kind: 'overdue',
      bucket,
      ruleKey: 'overdue',
      dedupeKey: `${subscription.id}:overdue:${bucket}`,
      daysRemaining,
    });
  }

  return { daysRemaining, candidates };
}

export function deriveNextReminderDate(
  sub: Pick<Subscription, 'status' | 'nextBillingDate' | 'reminderOffsetsDays'>,
  today: YmdString,
): YmdString | null {
  if (sub.status !== 'active') {
    return null;
  }
  const daysRemaining = diffCalendarDays(today, sub.nextBillingDate);
  let matchedOffset: number | null = null;
  for (const offset of sub.reminderOffsetsDays) {
    if (offset <= daysRemaining && (matchedOffset === null || offset > matchedOffset)) {
      matchedOffset = offset;
    }
  }
  if (matchedOffset === null) {
    return null;
  }
  return addDaysYmd(sub.nextBillingDate, -matchedOffset);
}
