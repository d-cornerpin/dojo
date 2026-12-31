// The Dojo's own restart (after an update, or asked for) runs the same stop as a SIGTERM from outside.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const HOME = await vi.hoisted(async () => `${process.env.DOJO_TEST_HOME_ROOT || (await import('node:os')).tmpdir()}/dojo-tidy-restart-${process.pid}`);

vi.mock('../home.js', () => ({
  homeDir: (): string => HOME,
  dojoDir: (...segs: string[]): string => path.join(HOME, '.dojo', ...segs),
}));

import { restartDojo } from '../gateway/routes/system.js';

let exit: ReturnType<typeof vi.fn>;
let others: NodeJS.SignalsListener[];

beforeEach(() => {
  vi.useFakeTimers();
  exit = vi.fn();
  vi.spyOn(process, 'exit').mockImplementation(exit as unknown as typeof process.exit);
  // Only this test's stand-in for the server's stop handler may hear the signal.
  others = process.listeners('SIGTERM') as NodeJS.SignalsListener[];
  process.removeAllListeners('SIGTERM');
});
afterEach(() => {
  process.removeAllListeners('SIGTERM');
  for (const l of others) process.on('SIGTERM', l);
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(HOME, { recursive: true, force: true });
});

describe('a restart goes through the normal stop', () => {
  it('runs the stop handler and leaves ending the process to it', () => {
    const stop = vi.fn();
    process.on('SIGTERM', stop);
    restartDojo('test');
    vi.advanceTimersByTime(300);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
  });

  it('still ends the process when the stop never finishes', () => {
    process.on('SIGTERM', () => {});
    restartDojo('test');
    vi.advanceTimersByTime(20_300);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('ends at once while there is no stop handler yet', () => {
    restartDojo('test');
    vi.advanceTimersByTime(300);
    expect(exit).toHaveBeenCalledWith(0);
  });
});
