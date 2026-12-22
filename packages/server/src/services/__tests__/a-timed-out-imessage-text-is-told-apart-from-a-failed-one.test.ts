// A text whose imsg helper timed out is told apart from a text that certainly failed: the timed-out text may
// already have gone, so the result says so, and it is tried again only after a minute's wait the fake clock moves.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { promisify } from 'node:util';

const out = vi.hoisted(() => ({ stdout: '' }));
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>();
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: async () => ({ stdout: out.stdout, stderr: '' }) });
  return { ...real, default: { ...real, execFile }, execFile };
});

// The helper is a stand-in: getImsgPath points where the test says, and every run is this one mock.
const imsg = vi.hoisted(() => ({ path: null as string | null }));
const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => imsg.path,
  runMessagesProgram: runMock,
}));

import { runMigrations } from '../../db/migrations.js';
import { sendIMessage, sendIMessageText } from '../imessage-bridge.js';
import { imsgRebuilt } from '../imessage-health.js';

const OWNER = '+12025550198';

beforeAll(() => { runMigrations(); });
beforeEach(() => { runMock.mockReset(); imsgRebuilt(); });

describe('a timed-out imsg text is told apart from a failed one', () => {
  it('a helper that times out gives timed-out, not failed, and sendIMessage says false', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async () => {
      throw Object.assign(new Error('/stand-in/imsg failed (timed out after 15000 ms)'), { timedOut: true });
    });
    // Every minute's wait before a repeated try is a plain timer: the fake clock moves it, the telling stands.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const first = sendIMessageText(OWNER, 'hello');
      await vi.advanceTimersByTimeAsync(1);      // the first try meets its bound and starts the wait
      await vi.advanceTimersByTimeAsync(60_000); // the minute before the second try
      await vi.advanceTimersByTimeAsync(60_000); // the minute before the third
      expect(await first).toBe('timed-out');
      const second = sendIMessage(OWNER, 'hello');
      await vi.advanceTimersByTimeAsync(1);
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await second).toBe(false);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('a helper that crashes falls back to AppleScript and gives sent', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async (program: string) => {
      if (program === '/stand-in/imsg') throw new Error('/stand-in/imsg failed (exit 133)');
      return '';
    });
    expect(await sendIMessageText(OWNER, 'hello')).toBe('sent');
  });

  it('a helper that succeeds gives sent', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async () => '');
    expect(await sendIMessageText(OWNER, 'hello')).toBe('sent');
  });
});
