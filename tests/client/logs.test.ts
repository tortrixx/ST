import { describe, expect, it } from 'vitest';
import type { SchedulerRunDto } from '../../src/client/api/client';
import { translate } from '../../src/client/i18n/core';
import { formatIsoShort } from '../../src/client/lib/format';
import {
  formatDeliveryRule,
  groupSchedulerRuns,
  isIdleSchedulerRun,
} from '../../src/client/lib/logs';

function makeRun(id: string, overrides: Partial<SchedulerRunDto> = {}): SchedulerRunDto {
  return {
    id,
    startedAt: '2026-12-16T13:00:00.000Z',
    finishedAt: '2026-12-16T13:00:01.000Z',
    timezone: 'Asia/Shanghai',
    localHour: 21,
    inWindow: true,
    checkedCount: 0,
    matchedCount: 0,
    dedupedCount: 0,
    sentCount: 0,
    autoRenewedCount: 0,
    status: 'ok',
    reason: '',
    ...overrides,
  };
}

describe('client logs helpers', () => {
  it('classifies idle runs strictly by status, counts, and empty reason', () => {
    expect(isIdleSchedulerRun(makeRun('idle', { checkedCount: 5 }))).toBe(true);
    expect(isIdleSchedulerRun(makeRun('completed', { status: 'completed' }))).toBe(true);
    expect(isIdleSchedulerRun(makeRun('matched', { matchedCount: 1 }))).toBe(false);
    expect(isIdleSchedulerRun(makeRun('sent', { sentCount: 1 }))).toBe(false);
    expect(isIdleSchedulerRun(makeRun('renewed', { autoRenewedCount: 1 }))).toBe(false);
    expect(isIdleSchedulerRun(makeRun('err', { status: 'error' }))).toBe(false);
    expect(isIdleSchedulerRun(makeRun('note', { reason: 'Skipped 1 item' }))).toBe(false);
  });

  it('keeps the latest run visible and folds consecutive idle streaks', () => {
    expect(groupSchedulerRuns([])).toEqual([]);
    expect(groupSchedulerRuns([makeRun('r1')])).toEqual([{ kind: 'run', run: makeRun('r1') }]);

    const twentyFiveIdle = Array.from({ length: 25 }, (_, i) => makeRun(`idle-${i}`));
    const grouped = groupSchedulerRuns(twentyFiveIdle);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toEqual({ kind: 'run', run: twentyFiveIdle[0] });
    expect(grouped[1]).toEqual({
      kind: 'idle-group',
      id: 'idle-1',
      runs: twentyFiveIdle.slice(1),
    });

    const mixed = [
      makeRun('latest'),
      makeRun('i1'),
      makeRun('i2'),
      makeRun('sent-1', { matchedCount: 1, sentCount: 1 }),
      makeRun('isolated-idle'),
      makeRun('err-1', { status: 'error', reason: 'D1 timeout' }),
      makeRun('i3'),
      makeRun('i4'),
      makeRun('i5'),
    ];
    const mixedGrouped = groupSchedulerRuns(mixed);
    expect(mixedGrouped.map((e) => (e.kind === 'run' ? e.run.id : `group:${e.runs.length}`))).toEqual([
      'latest',
      'group:2',
      'sent-1',
      'isolated-idle',
      'err-1',
      'group:3',
    ]);
  });

  it('formats delivery rule keys into localized labels', () => {
    const tEn = (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) =>
      translate('en', key, vars);
    const tZh = (key: Parameters<typeof translate>[1], vars?: Parameters<typeof translate>[2]) =>
      translate('zh', key, vars);

    expect(formatDeliveryRule('offset_0', tEn)).toBe('Due today');
    expect(formatDeliveryRule('offset_7', tEn)).toBe('7d before due');
    expect(formatDeliveryRule('offset:3', tZh)).toBe('提前 3 天提醒');
    expect(formatDeliveryRule('overdue', tZh)).toBe('逾期重复提醒');
    expect(formatDeliveryRule('manual_test', tEn)).toBe('Manual test');
    expect(formatDeliveryRule('third_party_api', tZh)).toBe('第三方触发');
    expect(formatDeliveryRule('custom_rule', tEn)).toBe('custom_rule');
    expect(formatDeliveryRule('', tEn)).toBe('—');
  });

  it('formats ISO timestamps in the workspace timezone and falls back if invalid', () => {
    const iso = '2026-12-16T16:30:00.000Z';
    const tokyo = formatIsoShort(iso, 'Asia/Tokyo');
    const utc = formatIsoShort(iso, 'UTC');
    expect(tokyo).not.toBe(utc);
    expect(tokyo).toMatch(/01:30|1:30/);
    expect(utc).toMatch(/16:30|4:30/);
    expect(() => formatIsoShort(iso, 'Invalid/Zone')).not.toThrow();
    expect(formatIsoShort(null, 'UTC')).toBe('—');
  });
});
