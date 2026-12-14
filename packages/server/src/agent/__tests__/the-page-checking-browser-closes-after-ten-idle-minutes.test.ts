// The shared page browser restarts a 10-minute clock on every use; idle, it closes, and the next use launches a new one.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const launch = vi.hoisted(() => vi.fn());
vi.mock('playwright', () => ({ chromium: { launch } }));

import { getBrowser } from '../site-snapshot.js';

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

describe('the page-checking browser closes after ten idle minutes', () => {
  it('ten idle minutes close the browser', async () => {
    const b = fakeBrowser();
    launch.mockResolvedValue(b);
    await getBrowser();

    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(b.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000 + 10);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('a new use restarts the clock', async () => {
    const b = fakeBrowser();
    launch.mockResolvedValue(b);
    await getBrowser();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    await getBrowser();
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(b.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000 + 10);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('after a close the next use launches a new browser', async () => {
    const first = fakeBrowser();
    const second = fakeBrowser();
    launch.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await getBrowser();
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 10);

    expect(await getBrowser()).toBe(second);
    expect(launch).toHaveBeenCalledTimes(2);
  });
});
