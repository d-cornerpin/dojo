// The agent's own iMessage with files: when something reached the person (the words, or with no words one of the
// files), the send is one delivered row naming each file that did not go, and the request it answers is closed, so it
// is not served again. Driven through executeTool, with a stand-in `imsg` that refuses one file.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/reply-sender.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../config/platform.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isPrimaryAgent: () => true }));
vi.mock('../../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});

import '../../tools/cat/comms.js';
import { homeDir } from '../../../home.js';
import { testDb, AGENT } from './helpers/reply-sender.js';
import { imsgToolWorld, imsgCalls, requestByIMessage, imessageSend, askState } from './helpers/imsg-tool-send.js';

const files = { went: '', missed: '' };
imsgToolWorld('case "$*" in *missed.png*) exit 1;; esac\nexit 0');
beforeAll(() => {
  const dir = path.join(homeDir(), '.dojo', 'uploads', AGENT);
  fs.mkdirSync(dir, { recursive: true });
  for (const k of ['went', 'missed'] as const) { files[k] = path.join(dir, `${k}.png`); fs.writeFileSync(files[k], 'PNG'); }
});

const rows = (): Array<{ id: string; outcome: string; detail: string | null }> =>
  testDb().prepare("SELECT id, outcome, detail FROM deliveries WHERE tool = 'imessage_send' ORDER BY rowid").all() as never;

describe('a tool send with a missed file', () => {
  it('words and a file that does not go: the words go once, one delivered row names the file, the request is closed', async () => {
    const id = requestByIMessage();
    await imessageSend({ message: 'The roof photo.', attachments: [files.missed] });
    expect(imsgCalls().filter((c) => c.includes('--text'))).toHaveLength(1);
    expect(rows()).toMatchObject([{ outcome: 'delivered', detail: expect.stringContaining('attachment missed.png not sent') }]);
    expect(askState(id)).toEqual({ state: 'done', result_delivery_id: rows()[0].id });
  });

  it('two files and no words, one does not go: one delivered row, the request is closed', async () => {
    const id = requestByIMessage();
    await imessageSend({ message: '', attachments: [files.went, files.missed] });
    expect(rows()).toMatchObject([{ outcome: 'delivered', detail: expect.stringContaining('attachment missed.png not sent') }]);
    expect(askState(id).state).toBe('done');
  });

  it('control: a single file that does not go and no words: one failed row, the request stays open', async () => {
    const id = requestByIMessage();
    await imessageSend({ message: '', attachments: [files.missed] });
    expect(rows()).toMatchObject([{ outcome: 'failed' }]);
    expect(askState(id).state).toBe('claimed');
  });
});
