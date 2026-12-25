// A timed-out text may already have reached Messages: the Dojo waits a minute and looks. When Messages has the
// text, it is taken as sent, and imsg is never run a second time (a second send would hand the person twice).
// The script run is a stand-in, the look-up answers what the test says, and the clock is fake.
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

describe('a timed-out imsg text found in Messages is not sent again', () => {
  it('Messages has the text after the wait, so nothing is sent a second time', async () => {
    imsg.path = '/stand-in/imsg';
    foundMock.mockReturnValue(true); // Messages already holds the text
    runMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error('/stand-in/imsg failed (timed out after 15000 ms)'), { timedOut: true });
    });
    const sent = sendIMessage(OWNER, 'hello');
    await vi.advanceTimersByTimeAsync(1);          // let the first try meet its bound and start the wait
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before a second try would be asked
    expect(await sent).toBe(true);
    expect(runMock, 'imsg ran once: a text Messages already has is never sent again').toHaveBeenCalledTimes(1);
    expect(foundMock, 'the look-up asked before any second try').toHaveBeenCalledTimes(1);
    expect(stuckNotice(), 'a text that went out tells the owner nothing').toBeUndefined();
  });
});
