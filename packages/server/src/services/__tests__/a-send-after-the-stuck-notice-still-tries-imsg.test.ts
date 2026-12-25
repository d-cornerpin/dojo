// The stuck notice switches nothing off on the send path: after three timed-out texts have told the owner,
// a later text and a later file each still ask imsg, and a send that works ends the notice. The script run is
// a stand-in, the look-up into Messages says the text never went, and the clock is fake.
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
vi.mock('../imessage-sent-check.js', () => ({ messagesVerdictSince: (_to: string, _words: string, _since: number, lookBetweenTries?: boolean) => ({ state: lookBetweenTries && foundMock() ? 'sent' : 'unknown' }), fileVerdictSince: vi.fn((): { state: 'unknown' } => ({ state: 'unknown' })) }));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { sendIMessage, sendIMessageText, sendIMessageWithAttachment } from '../imessage-bridge.js';
import { imsgRebuilt } from '../imessage-health.js';

const OWNER = '+12025550198';
const stuckNotice = (): { value: string } | undefined => getDb().prepare(
  "SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'",
).get() as { value: string } | undefined;
const timeOut = async (): Promise<never> => {
  throw Object.assign(new Error('/stand-in/imsg failed (timed out after 15000 ms)'), { timedOut: true });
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

describe('a send after the stuck notice still tries imsg', () => {
  it('a later text and a later file each ask imsg, and a send that works ends the notice', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(timeOut);           // three timed-out text tries tell the owner
    const words = sendIMessageText(OWNER, 'hello');
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await words).toBe('timed-out');
    expect(stuckNotice(), 'the third time-out stands the notice').toBeDefined();
    runMock.mockReset();
    runMock.mockImplementation(async () => '');    // the helper answers again
    expect(await sendIMessage(OWNER, 'again')).toBe(true);
    expect(runMock.mock.calls.map((c) => c[0]), 'a text after the notice still asks imsg').toContain('/stand-in/imsg');
    expect(stuckNotice(), 'a send that works ends the notice').toBeUndefined();
    runMock.mockClear();
    expect(await sendIMessageWithAttachment(OWNER, file)).toBeNull();
    expect(runMock.mock.calls.map((c) => c[0]), 'a file after the notice still asks imsg').toContain('/stand-in/imsg');
  });
});
