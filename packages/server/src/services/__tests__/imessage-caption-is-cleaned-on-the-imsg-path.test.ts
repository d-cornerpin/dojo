// The words sent with a picture or file are cleaned like every other iMessage text, on the imsg path too, and go
// before the file. imsg itself is a mock: nothing real is run.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const runMock = vi.hoisted(() => vi.fn(async (_program: string, _argv: readonly string[]) => ''));
vi.mock('../imessage-run.js', async (orig) => ({
  ...(await orig<typeof import('../imessage-run.js')>()),
  getImsgPath: () => '/fake/imsg',
  runMessagesProgram: runMock,
}));

import { runMigrations } from '../../db/migrations.js';
import { getDb } from '../../db/connection.js';
import { homeDir } from '../../home.js';
import { sendIMessageWithAttachments } from '../imessage-bridge.js';

const OWNER = '+15550100198';
let file = '';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'full' }]));
  file = path.join(homeDir(), '.dojo', 'uploads', 'agent-x', 'x.png');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'PNG');
});
beforeEach(() => runMock.mockClear());

async function sends(words: string): Promise<string[][]> {
  await sendIMessageWithAttachments(OWNER, words, [file]);
  return runMock.mock.calls.map((c) => [...(c[1] as readonly string[])]);
}
const textArg = (argv: string[]): string | undefined => { const i = argv.indexOf('--text'); return i < 0 ? undefined : argv[i + 1]; };

describe('the words with a file are cleaned', () => {
  it('strips bold marks, then sends the file bare', async () => {
    const [words, photo] = await sends('**Here** is the plan');
    expect(textArg(words)).toBe('Here is the plan');
    expect(photo).toContain('--file');
    expect(photo).not.toContain('--text');
  });
  it('strips headings and extra blank lines', async () => { expect(textArg((await sends('# Title\n\n\n\nbody'))[0])).toBe('Title\n\nbody'); });
  it('plain words are untouched', async () => { expect(textArg((await sends('plain words'))[0])).toBe('plain words'); });
  it('no words, only the file', async () => { expect(await sends('')).toHaveLength(1); });
});
