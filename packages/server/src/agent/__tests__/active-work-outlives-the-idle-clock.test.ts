import { afterEach, expect, it, vi } from 'vitest';
const warn = vi.hoisted(() => vi.fn());
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn }) }));
import { held, hold, startIdleClock } from '../idle-close.js';

afterEach(() => { vi.useRealTimers(); });

it('counts each owner once and waits for a failed close before reopening', async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  const close = vi.fn(() => new Promise<void>((_, reject) => { finish = () => reject(Error('test failure')); }));
  const a = hold('test', 25, close);
  const b = hold('test', 25, close);
  a(); a();
  await vi.advanceTimersByTimeAsync(50);
  expect(close).not.toHaveBeenCalled();
  b();
  await vi.advanceTimersByTimeAsync(25);
  expect(close).toHaveBeenCalledTimes(1);
  const work = vi.fn(async () => 1);
  const pending = held('test', 25, async () => {}, work);
  await vi.advanceTimersByTimeAsync(100);
  expect(work).not.toHaveBeenCalled();
  finish();
  expect(await pending).toBe(1);
  expect(warn).toHaveBeenCalledWith('Idle close failed', { key: 'test', error: 'Error: test failure' });
});

it('keeps the existing ten minute default', async () => {
  vi.useFakeTimers();
  const close = vi.fn(async () => {});
  startIdleClock('ordinary', close);
  await vi.advanceTimersByTimeAsync(599999);
  expect(close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(close).toHaveBeenCalledTimes(1);
});
