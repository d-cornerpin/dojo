// A text whose imsg helper timed out is tried again: the Dojo waits a minute and asks Messages whether the text
// went anyway, and only sends again when it did not. Here the second try goes out, so the owner stands no notice.
// The script run is a stand-in and the clock is fake, so the minute passes in a moment.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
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

// The look-up into Messages answers what this test says, never a real database.
const foundMock = vi.hoisted(() => vi.fn((): boolean => false));
vi.mock('../imessage-sent-check.js', () => ({ messagesVerdictSince: (_to: string, _words: string, _since: number, lookBetweenTries?: boolean) => ({ state: lookBetweenTries && foundMock() ? 'sent' : 'unknown' }) }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { sendIMessage } from '../imessage-bridge.js';
import { imsgRebuilt } from '../imessage-health.js';

const OWNER = '+12025550198';
const stuckNotice = (): { value: string } | undefined => getDb().prepare(
  "SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'",
).get() as { value: string } | undefined;

beforeAll(() => { runMigrations(); });
beforeEach(() => { runMock.mockReset(); foundMock.mockReset(); imsgRebuilt(); vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('a timed-out imsg text is tried again after a minute', () => {
  it('the second try goes out after one wait, and the owner is told nothing', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error('/stand-in/imsg failed (timed out after 15000 ms)'), { timedOut: true });
    });
    const sent = sendIMessage(OWNER, 'hello');
    await vi.advanceTimersByTimeAsync(1);          // let the first try meet its bound and start the wait
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before the second try
    expect(await sent).toBe(true);
    expect(runMock, 'imsg ran twice in all, never another way').toHaveBeenCalledTimes(2);
    expect(runMock.mock.calls.map((c) => c[0])).toEqual(['/stand-in/imsg', '/stand-in/imsg']);
    expect(foundMock, 'the look-up asked before sending again').toHaveBeenCalledTimes(1);
    expect(stuckNotice(), 'a text that went out tells the owner nothing').toBeUndefined();
  });
});
