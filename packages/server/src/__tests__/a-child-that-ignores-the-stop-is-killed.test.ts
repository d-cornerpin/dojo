// A child that ignores the stop, or whose pipes never close, is killed outright and the wait for it ends.
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { attachIdleBound, type WatchableChild } from '../child-idle-bound.js';
import { scratchDojo, HELPER } from '../agent/tools/__tests__/scratch-dojo.js';

const dojo = await scratchDojo('deaf-command');

afterEach(() => { vi.useRealTimers(); });

describe('a silent child that never closes', () => {
  it('gets SIGTERM, then SIGKILL, and the call settles', async () => {
    vi.useFakeTimers();
    const signals: string[] = [];
    const child = Object.assign(new EventEmitter(), { kill: (s?: string) => signals.push(String(s)) }) as unknown as WatchableChild;
    const ran = attachIdleBound(child, { idleMs: 1_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await ran).toMatchObject({ killed: true, signal: 'SIGKILL', message: 'no output for 1s' });
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
  });
});

describe('a shell command that printed, then ignored the stop', () => {
  it('still says that silence ended it, and keeps what it printed', async () => {
    const answer = await dojo.text(HELPER, 'shell', { script: 'echo started; trap "" TERM; sleep 30', timeout: 1_000 });
    expect(answer).toContain('stopped: no output for 1s (killed by SIGKILL)');
    expect(answer).toContain('started');
  }, 20_000);
});
