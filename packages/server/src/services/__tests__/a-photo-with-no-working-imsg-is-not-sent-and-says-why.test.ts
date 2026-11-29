// A file goes only by imsg. With no imsg that can send, or one whose send fails, nothing is handed to Messages for
// the file. With words, the words go once and the record is delivered, naming the file and why; a file alone is failed. imsg and osascript are a mock.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const imsg = vi.hoisted(() => ({ path: null as string | null }));
const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => imsg.path,
  runMessagesProgram: runMock,
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { sendIMessageWithAttachments } from '../imessage-bridge.js';

const OWNER = '+15550100198';
const NO_HELPER = 'no iMessage helper (imsg) that can send files is installed; the Dojo repairs it at start-up';
let file = '';

const rows = () => getDb().prepare("SELECT outcome, detail FROM deliveries WHERE channel = 'imessage' ORDER BY rowid DESC LIMIT 1")
  .all() as Array<{ outcome: string; detail: string | null }>;
const scripts = () => runMock.mock.calls.filter((c) => c[0] === 'osascript').map((c) => (c[1] as readonly string[]).join(' '));

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  file = path.join(homeDir(), '.dojo', 'uploads', 'agent-x', 'pic.png');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'PNG');
});
beforeEach(() => {
  runMock.mockReset();
  runMock.mockImplementation(async () => '');
  imsg.path = null;
});

describe('a photo with no imsg that can send', () => {
  it('is not handed to Messages; the words go once and the record is delivered, naming the file and why', async () => {
    const r = await sendIMessageWithAttachments(OWNER, 'the words', [file]);
    expect(scripts()).toHaveLength(1);
    expect(scripts()[0]).not.toContain('POSIX file');
    expect(r).toMatchObject({ sentFiles: [], failedFiles: [file], textSent: true, fileWhy: NO_HELPER });
    expect(rows()[0].outcome).toBe('delivered');
    expect(rows()[0].detail).toContain(`attachment pic.png not sent: ${NO_HELPER}`);
  });

  it('names the first line of the error when imsg failed, and nothing goes to Messages for the file', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async (program) => {
      if (program === '/stand-in/imsg') throw new Error('/stand-in/imsg failed (ended by SIGTRAP)\nFatal error: could not load resource bundle');
      return '';
    });
    const r = await sendIMessageWithAttachments(OWNER, '', [file]);
    expect(scripts()).toHaveLength(0);
    expect(r.fileWhy).toBe('the imsg helper failed: /stand-in/imsg failed (ended by SIGTRAP)');
    expect(rows()[0]).toMatchObject({ outcome: 'failed' });
    expect(rows()[0].detail).not.toContain('resource bundle');
  });

  it('control: a photo imsg sent is recorded as before', async () => {
    imsg.path = '/stand-in/imsg';
    const r = await sendIMessageWithAttachments(OWNER, '', [file]);
    expect(r).toMatchObject({ ok: true, sentFiles: [file], fileWhy: null });
    expect(rows()[0]).toEqual({ outcome: 'delivered', detail: 'attachment pic.png' });
  });
});
