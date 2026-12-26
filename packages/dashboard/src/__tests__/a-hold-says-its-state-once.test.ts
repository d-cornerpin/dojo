import { expect, it } from 'vitest';
import { holdLine } from '../lib/task-status';

it.each([
  ['blocked', '', 'Blocked before the upgrade; no reason recorded.', 'Blocked before the upgrade; no reason recorded.'],
  ['paused', '', 'Paused by you.', 'Paused by you.'],
  ['paused', ' until noon', 'Paused by you.', 'Paused until noon: by you.'],
  ['blocked', '', 'blocked on the supplier', 'Blocked on the supplier'],
  ['blocked', '', 'Blocked drain in the kitchen.', 'Blocked: Blocked drain in the kitchen.'],
  ['paused', ' until noon', 'Paused.', 'Paused until noon'],
  ['blocked', '', 'Waiting for the key.', 'Blocked: Waiting for the key.'],
  ['paused', ' until noon', null, 'Paused until noon'],
] as const)('%s%s with %s', (hold, until, reason, line) => {
  expect(holdLine(hold, until, reason)).toBe(line);
});
