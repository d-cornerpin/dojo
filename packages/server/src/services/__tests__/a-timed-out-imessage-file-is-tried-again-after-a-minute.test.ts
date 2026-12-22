// A file whose imsg run timed out is tried by the one retry rule: a minute's wait and a look into Messages
// between the tries, and the stuck notice only after the third. The script run is a stand-in, the look-up
// answers what this test says, and the clock is fake, so the minute passes in a moment.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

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
vi.mock('../imessage-sent-check.js', () => ({ fileInMessagesSince: foundMock, fileVerdictSince: vi.fn((): { state: 'unknown' } => ({ state: 'unknown' })) }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { sendIMessageWithAttachment } from '../imessage-bridge.js';
import { imsgRebuilt } from '../imessage-health.js';

const OWNER = '+12025550198';
const stuckNotice = (): { value: string } | undefined => getDb().prepare(
  "SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'",
).get() as { value: string } | undefined;
const noticeRows = (): number => (getDb().prepare(
  "SELECT COUNT(*) AS n FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'",
).get() as { n: number }).n;
const timeOut = async (): Promise<never> => {
  throw Object.assign(new Error('/stand-in/imsg failed (timed out after 30000 ms)'), { timedOut: true });
};
let file = '';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  file = path.join(homeDir(), '.dojo', 'uploads', 'agent-x', 'pic.png');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'PNG');
});
beforeEach(() => { runMock.mockReset(); foundMock.mockReset(); imsgRebuilt(); vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('a timed-out imsg file is tried again after a minute', () => {
  it('the second run goes out after one wait, and the owner is told nothing', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementationOnce(timeOut);
    const why = sendIMessageWithAttachment(OWNER, file);
    await vi.advanceTimersByTimeAsync(1);          // let the first try meet its bound and start the wait
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before the second try
    expect(await why).toBeNull();
    expect(runMock, 'imsg ran twice in all').toHaveBeenCalledTimes(2);
    expect(foundMock, 'the look-up asked before sending again').toHaveBeenCalledWith(OWNER, file, expect.any(Number));
    expect(stuckNotice(), 'a file that went out tells the owner nothing').toBeUndefined();
  });

  it('a file Messages says is sent is not sent again', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementationOnce(timeOut);
    foundMock.mockReturnValueOnce(true);
    const why = sendIMessageWithAttachment(OWNER, file);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await why, 'a file Messages says sent counts as sent').toBeNull();
    expect(runMock, 'Messages holds it, so imsg is not asked again').toHaveBeenCalledTimes(1);
    expect(stuckNotice(), 'a file that went tells the owner nothing').toBeUndefined();
  });

  it('three time-outs return a reason and stand the stuck notice once', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(timeOut);
    const why = sendIMessageWithAttachment(OWNER, file);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before the second try
    expect(stuckNotice(), 'the second time-out tells the owner nothing').toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before the third try
    expect(await why).toContain('the imsg helper failed');
    expect(runMock, 'three tries in all').toHaveBeenCalledTimes(3);
    expect(stuckNotice()?.value).toContain('Automation');
    expect(stuckNotice()?.value).toContain('ends by itself');
    expect(noticeRows(), 'the owner is told once, not once per try').toBe(1);
  });
});
