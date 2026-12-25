// An update's 15 minutes are minutes of running: a Mac switched off right after it does not undo it next morning.
import { it, expect, afterAll } from 'vitest';
import { decideAutoRollback, updateIsStarting, watchingSince, type UpdateMarker } from '../../../../../watchdog/src/auto-rollback.js';

const MIN = 60_000;
const EVENING = Date.parse('2026-11-16T22:00:00Z');
const MORNING = Date.parse('2026-11-17T07:00:00Z');
const marker = { phase: 'booting-new', bootAttempts: 1, rollbackCount: 0, confirmedHealthyAt: null,
  firstBootAt: new Date(EVENING).toISOString(), updatedAt: new Date(EVENING).toISOString() } as UpdateMarker;

afterAll(() => { watchingSince(0); });

it('counts from when the watchdog began watching, when that is later than the first start', () => {
  watchingSince(MORNING);
  expect(decideAutoRollback(marker, MORNING)).toEqual({ action: 'none' });
  expect(updateIsStarting(marker, MORNING)).toBe(true);
  expect(decideAutoRollback(marker, MORNING + 16 * MIN)).toEqual({ action: 'rollback' });
  expect(decideAutoRollback({ ...marker, bootAttempts: 3 }, MORNING)).toEqual({ action: 'rollback' });
});
