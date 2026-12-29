// The shared page browser restarts a 3-minute clock on every use; idle, it closes, and the next use launches a new one.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright', () => ({ chromium: { launch } }));

import { getBrowser, openPage, finishPage } from '../site-snapshot.js';

// Fake data only: a browser that reports itself connected until closed.
function fakeBrowser() {
  const b = {
    open: true,
    isConnected: () => b.open,
    on: vi.fn(),
    close: vi.fn().mockImplementation(async () => { b.open = false; }),
  };
  return b;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  launch.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the page-checking browser closes after three idle minutes', () => {
  it('three idle minutes close the browser', async () => {
    const b = fakeBrowser();
    launch.mockResolvedValue(b);
    await getBrowser();

    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(b.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000 + 10);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('a new use restarts the clock', async () => {
    const b = fakeBrowser();
    launch.mockResolvedValue(b);
    await getBrowser();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await getBrowser();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(b.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000 + 10);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('after a close the next use launches a new browser', async () => {
    const first = fakeBrowser();
    const second = fakeBrowser();
    launch.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await getBrowser();
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 10);

    expect(await getBrowser()).toBe(second);
    expect(launch).toHaveBeenCalledTimes(2);
    await second.close();
  });
});

it.each(['context','page'])('retires a stalled %s and closes any late context', async failure => {
  let resolve!: (context: typeof old) => void;
  const old = { close: vi.fn(async () => {}), newPage: () => new Promise(() => {}) };
  const first = { ...fakeBrowser(), newContext: () => failure === 'page' ? Promise.resolve(old)
    : new Promise<typeof old>(done => { resolve = done; }) };
  const second = fakeBrowser();
  launch.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const caught = expect(openPage()).rejects.toThrow('The browser for pictures stopped answering.');
  await vi.advanceTimersByTimeAsync(15001);
  await caught;
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(await getBrowser()).toBe(second);
  if (failure === 'context') {
    resolve(old);
    await vi.advanceTimersByTimeAsync(1);
    expect(old.close).toHaveBeenCalledTimes(1);
  }
  await second.close();
});

it('bounds a close that never completes', async () => {
  const stuck = { close: () => new Promise(() => {}) };
  const done = finishPage(stuck as never);
  await vi.advanceTimersByTimeAsync(2001);
  await done;
});
