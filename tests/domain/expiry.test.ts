import { expect, it } from 'vitest';
import { expiryState } from '../../src/domain';

it.each([
  [-1, 'overdue'],
  [0, 'today'],
  [1, 'upcoming'],
  [7, 'upcoming'],
  [8, 'later'],
] as const)('classifies %i days remaining as %s', (days, state) => {
  expect(expiryState(days)).toBe(state);
});
