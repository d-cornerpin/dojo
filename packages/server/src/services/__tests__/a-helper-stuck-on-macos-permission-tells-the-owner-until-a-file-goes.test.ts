// When macOS holds the iMessage helper, the owner gets one notice telling him where to allow it, and it ends when
// the next file goes out; a rebuild of the helper tells nothing in advance. The script run is a stand-in.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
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

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { ensureSystemDeps } from '../ensure-system-deps.js';
import { tellOwner } from '../../healer/owner-notices.js';
import { homeDir } from '../../home.js';
import { sendIMessage, sendIMessageWithAttachment } from '../imessage-bridge.js';
import { imsgRebuilt } from '../imessage-health.js';

const OWNER = '+12025550198';
const notice = () => getDb().prepare("SELECT value FROM healer_state WHERE scope = 'owner_told' AND key = 'dep:imsg-permission'").get() as { value: string } | undefined;
let file = '';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  file = path.join(homeDir(), '.dojo', 'uploads', 'agent-x', 'pic.png');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'PNG');
});
beforeEach(() => { runMock.mockReset(); });

describe('a helper stuck on macOS permission', () => {
  it('a rebuild of imsg stands no notice', async () => {
    out.stdout = 'INSTALLED:imsg\n';
    await ensureSystemDeps();
    expect(notice()).toBeUndefined();
  });

  it('a rebuild of imsg clears a standing notice', async () => {
    tellOwner('dep:imsg-permission', 'x');
    out.stdout = 'INSTALLED:imsg\n';
    await ensureSystemDeps();
    expect(notice()).toBeUndefined();
  });

  it('a file the helper cannot send by macOS permission tells the owner once', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async () => {
      throw new Error('/stand-in/imsg failed (exit 1)\nexecution error: Not authorized to send Apple events to Messages. (-1743)');
    });
    const why = await sendIMessageWithAttachment(OWNER, file);
    expect(why).not.toBeNull();
    expect(notice()?.value).toContain('Automation');
    expect(notice()?.value).toContain('ends by itself');
  });

  it('a file that goes clears the notice and the next text tries the helper again', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async () => '');
    await sendIMessageWithAttachment(OWNER, file);
    expect(notice()).toBeUndefined();
    runMock.mockClear();
    const ok = await sendIMessage(OWNER, 'hello');
    expect(ok).toBe(true);
    expect(runMock.mock.calls.map((c) => c[0])).toContain('/stand-in/imsg');
  });

  it('a helper that ends by SIGTRAP tells nothing and texts still try it', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async () => {
      throw new Error('/stand-in/imsg failed (ended by SIGTRAP)');
    });
    const why = await sendIMessageWithAttachment(OWNER, file);
    expect(why).not.toBeNull();
    expect(notice()).toBeUndefined();
    runMock.mockClear();
    runMock.mockImplementation(async () => '');
    const ok = await sendIMessage(OWNER, 'hello');
    expect(ok).toBe(true);
    expect(runMock.mock.calls.map((c) => c[0])).toContain('/stand-in/imsg');
  });

  it('a rebuild after a hang clears the notice and a second hang tells it again', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async () => {
      throw Object.assign(new Error('/stand-in/imsg failed (timed out after 30000 ms)'), { timedOut: true });
    });
    // A hang is three tries a minute apart; the fake clock lets both hangs run in a moment.
    vi.useFakeTimers();
    const first = sendIMessageWithAttachment(OWNER, file);
    await vi.advanceTimersByTimeAsync(1);          // let the first try meet its bound and start the wait
    await vi.advanceTimersByTimeAsync(60_000);     // the minute before the second try
    await vi.advanceTimersByTimeAsync(60_000);     // and the minute before the third
    await first;
    imsgRebuilt();
    expect(notice()).toBeUndefined();
    const second = sendIMessageWithAttachment(OWNER, file);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await second;
    vi.useRealTimers();
    expect(notice()?.value).toContain('Automation');
    expect(notice()?.value).toContain('ends by itself');
  });

  it("a send ended by the owner's Stop tells nothing", async () => {
    imsg.path = '/stand-in/imsg';
    imsgRebuilt();
    runMock.mockImplementation(async () => {
      throw Object.assign(new Error("/stand-in/imsg failed (ended by the owner's Stop)"), { cutByTheStop: true });
    });
    const why = await sendIMessageWithAttachment(OWNER, file);
    expect(why).toContain('cut off');
    expect(notice()).toBeUndefined();
  });
});
