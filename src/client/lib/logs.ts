import type { SchedulerRunDto } from '@/client/api/client';
import type { MessageKey, TranslationVars } from '@/client/i18n';

export type SchedulerRunEntry =
  | { kind: 'run'; run: SchedulerRunDto }
  | { kind: 'idle-group'; id: string; runs: SchedulerRunDto[] };

/** True when a scheduled run succeeded with zero triggers, renewals, or notes. */
export function isIdleSchedulerRun(run: SchedulerRunDto): boolean {
  return (
    (run.status === 'ok' || run.status === 'completed') &&
    run.matchedCount === 0 &&
    run.sentCount === 0 &&
    run.autoRenewedCount === 0 &&
    !run.reason
  );
}

/**
 * Keep the latest run visible on top, and fold streaks of 2+ consecutive
 * no-op runs so an hourly schedule does not bury real events under idle noise.
 */
export function groupSchedulerRuns(runs: SchedulerRunDto[]): SchedulerRunEntry[] {
  if (runs.length === 0) return [];

  const entries: SchedulerRunEntry[] = [{ kind: 'run', run: runs[0] }];
  let idleStreak: SchedulerRunDto[] = [];

  const flushStreak = () => {
    if (idleStreak.length >= 2) {
      entries.push({ kind: 'idle-group', id: idleStreak[0].id, runs: idleStreak });
    } else if (idleStreak.length === 1) {
      entries.push({ kind: 'run', run: idleStreak[0] });
    }
    idleStreak = [];
  };

  for (let i = 1; i < runs.length; i++) {
    const run = runs[i];
    if (isIdleSchedulerRun(run)) {
      idleStreak.push(run);
    } else {
      flushStreak();
      entries.push({ kind: 'run', run });
    }
  }
  flushStreak();

  return entries;
}

/** Map internal rule keys like `offset_7`, `overdue`, `manual_test` to readable UI labels. */
export function formatDeliveryRule(
  ruleKey: string,
  t: (key: MessageKey, vars?: TranslationVars) => string,
): string {
  const trimmed = ruleKey.trim();
  if (!trimmed) return '—';
  const offsetMatch = /^offset[_:](\d+)$/.exec(trimmed);
  if (offsetMatch) {
    const days = Number(offsetMatch[1]);
    if (days === 0) return t('logs.rule.dueToday');
    return t('logs.rule.offsetDays', { days });
  }
  if (trimmed === 'overdue') return t('logs.rule.overdue');
  if (trimmed === 'manual_test') return t('logs.rule.manualTest');
  if (trimmed === 'third_party_api') return t('logs.rule.thirdPartyApi');
  return trimmed;
}
