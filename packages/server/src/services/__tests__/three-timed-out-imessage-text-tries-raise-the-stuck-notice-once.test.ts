// Three tries in all: the stuck notice is raised only by the third time-out in a row, once, and a Stop ends the
// tries there (a Stop is the owner's word, not a broken helper). The script run is a stand-in, the look-up says
// the text never went, and the clock is fake, so the two waits pass in a moment.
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
import { sendIMessage, sendIMessageText } from '../imessage-bridge.js';
import { imsgRebuilt } from '../imessage-health.js';
import { stoppedAgents } from '../../agent/shared-state.js';
import { notifyUserStop, stopWaiterCount } from '../../agent/stop-waiters.js';

const OWNER = '+12025550198';
const stuckNotice = (): { value: string } | undefined => getDb().prepare(
  "SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'",
).get() as { value: string } | undefined;
const noticeRows = (): number => (getDb().prepare(
  "SELECT COUNT(*) AS n FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'",
).get() as { n: number }).n;
const timeOut = async (): Promise<never> => {
  throw Object.assign(new Error('/stand-in/imsg failed (timed out after 15000 ms)'), { timedOut: true });
};

beforeAll(() => { runMigrations(); });
beforeEach(() => { runMock.mockReset(); foundMock.mockReset(); imsgRebuilt(); vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('three timed-out imsg text tries raise the stuck notice once', () => {
  it('the third time-out in a row tells the owner once, and nothing stands before it', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(timeOut);
    const sent = sendIMessage(OWNER, 'hello');
    await vi.advanceTimersByTimeAsync(1);          // let the first try meet its bound and start the wait
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before the second try
    expect(runMock, 'the second try runs').toHaveBeenCalledTimes(2);
    expect(stuckNotice(), 'the second time-out tells the owner nothing').toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before the third try
    expect(runMock, 'three tries in all').toHaveBeenCalledTimes(3);
    expect(await sent).toBe(false);
    expect(stuckNotice(), 'the third time-out tells the owner').toBeDefined();
    expect(noticeRows(), 'the owner is told once, not once per try').toBe(1);
    const words = sendIMessageText(OWNER, 'hello'); // the same send, read by its outcome word
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await words).toBe('timed-out');
  });

  it("the owner's Stop ends the tries there, with no notice", async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async (): Promise<never> => {
      throw Object.assign(new Error("/stand-in/imsg failed (ended by the owner's Stop)"), { cutByTheStop: true });
    });
    expect(await sendIMessage(OWNER, 'hello')).toBe(false);
    expect(runMock, 'a Stop is never tried again').toHaveBeenCalledTimes(1);
    expect(stuckNotice(), 'a Stop tells the owner nothing about the helper').toBeUndefined();
  });

  it("the owner's Stop during the wait ends the send at once, and nothing is sent after it", async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(timeOut);
    const words = sendIMessageText(OWNER, 'hello', { agentId: 'a1' });
    await vi.advanceTimersByTimeAsync(1);          // the first try times out and the wait starts
    stoppedAgents.add('a1');
    notifyUserStop('a1');
    expect(await words).toBe('cut');
    stoppedAgents.delete('a1');                    // the turn ends and lowers the flag
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runMock, 'no try after the Stop').toHaveBeenCalledTimes(1);
    expect(stuckNotice(), 'a Stop tells the owner nothing about the helper').toBeUndefined();
    expect(stopWaiterCount('a1')).toBe(0);
  });
});
