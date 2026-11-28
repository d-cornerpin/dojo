// When imsg cannot send a file, the plain AppleScript route gets a copy in a folder Messages can read, and the
// delivery record and the send's result say the file was handed over unconfirmed, and why imsg was not used.
// imsg and osascript are a mock: nothing real runs.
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
const STAGING = () => path.join(homeDir(), 'Library', 'Messages', 'Attachments', 'dojo');
let file = '';

const lastRow = () => getDb().prepare(
  "SELECT outcome, detail FROM deliveries WHERE channel = 'imessage' ORDER BY rowid DESC LIMIT 1",
).get() as { outcome: string; detail: string | null };
const fileScripts = () => runMock.mock.calls.map((c) => (c[1] as readonly string[]).join(' ')).filter((s) => s.includes('POSIX file'));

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
  fs.rmSync(STAGING(), { recursive: true, force: true });
});

describe('a file sent by the plain route', () => {
  it('is copied under the Messages attachments folder, a fresh folder per send, and that copy is sent', async () => {
    await sendIMessageWithAttachments(OWNER, '', [file]);
    await sendIMessageWithAttachments(OWNER, '', [file]);
    const sent = fileScripts().map((s) => /POSIX file "([^"]+)"/.exec(s)?.[1] ?? '');
    expect(sent).toHaveLength(2);
    for (const copy of sent) {
      expect(copy.startsWith(STAGING() + path.sep)).toBe(true);
      expect(path.basename(copy)).toBe('pic.png');
      expect(fs.readFileSync(copy, 'utf8')).toBe('PNG');
    }
    expect(sent[0]).not.toBe(sent[1]);
  });

  it('is recorded and reported as handed over unconfirmed, naming a missing imsg', async () => {
    const r = await sendIMessageWithAttachments(OWNER, '', [file]);
    expect(lastRow().detail).toBe('attachment pic.png handed to Messages by the plain route, not the imsg helper '
      + '(no imsg that can send is installed); delivery not confirmed');
    expect(r.unconfirmed).toContain('delivery not confirmed');
  });

  it('names the first line of the error when imsg failed', async () => {
    imsg.path = '/stand-in/imsg';
    runMock.mockImplementation(async (program) => {
      if (program === '/stand-in/imsg') throw new Error('/stand-in/imsg failed (ended by SIGTRAP)\nFatal error: could not load resource bundle');
      return '';
    });
    const r = await sendIMessageWithAttachments(OWNER, 'the words', [file]);
    expect(r.unconfirmed).toContain('(imsg failed: /stand-in/imsg failed (ended by SIGTRAP))');
    expect(lastRow().detail).toContain('(imsg failed: /stand-in/imsg failed (ended by SIGTRAP)); delivery not confirmed');
    expect(lastRow().detail).not.toContain('resource bundle');
  });

  it('is not sent at all when it cannot be copied where Messages can read it', async () => {
    fs.mkdirSync(path.dirname(STAGING()), { recursive: true });
    fs.writeFileSync(STAGING(), 'a file where the folder should be');
    const r = await sendIMessageWithAttachments(OWNER, '', [file]);
    expect(fileScripts()).toHaveLength(0);
    expect(r.failedFiles).toEqual([file]);
    expect(lastRow().outcome).toBe('failed');
    fs.rmSync(STAGING(), { force: true });
  });

  it('control: a file imsg sent is recorded as before, with no copy and nothing unconfirmed', async () => {
    imsg.path = '/stand-in/imsg';
    const r = await sendIMessageWithAttachments(OWNER, '', [file]);
    expect(r.unconfirmed).toBeNull();
    expect(lastRow()).toEqual({ outcome: 'delivered', detail: 'attachment pic.png' });
    expect(fs.existsSync(STAGING())).toBe(false);
  });
});
