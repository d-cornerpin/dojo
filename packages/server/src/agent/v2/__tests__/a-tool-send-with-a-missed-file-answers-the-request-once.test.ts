// The agent's own iMessage with files: when something reached the person (the words, or with no words one of the
// files), the send is one delivered row naming each file that did not go, and the request it answers is closed, so it
// is not served again. Driven through executeTool, with a stand-in `imsg` that refuses one file.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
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
import { executeTool } from '../../tools/index.js';
import { runMigrations } from '../../../db/migrations.js';
import { homeDir } from '../../../home.js';
import { plantImsg } from '../../../services/__tests__/imsg-stand-in.js';
import { openTurnContext, endTurnContext } from '../../turn-context.js';
import { freshReplyDb, setApproved, testDb, AGENT, PERSON } from './helpers/reply-sender.js';
import { claimedAsk } from './helpers/owner-stop.js';
import { pickedUp } from './helpers/live-turn.js';

const IMSG = path.join(homeDir(), '.dojo', 'bin', 'imsg');
const LOG = path.join(homeDir(), 'imsg-calls');
const ORIGINAL_PATH = process.env.PATH;
const files = { went: '', missed: '' };

beforeAll(() => {
  // The stand-in logs each call and refuses the file named missed.png.
  plantImsg(`echo "$*" >> "${LOG}"\ncase "$*" in *missed.png*) exit 1;; esac\nexit 0`, IMSG);
  process.env.PATH = `${path.dirname(IMSG)}:${ORIGINAL_PATH}`;
  const dir = path.join(homeDir(), '.dojo', 'uploads', AGENT);
  fs.mkdirSync(dir, { recursive: true });
  for (const k of ['went', 'missed'] as const) { files[k] = path.join(dir, `${k}.png`); fs.writeFileSync(files[k], 'PNG'); }
});
afterAll(() => { process.env.PATH = ORIGINAL_PATH; });

const rows = (): Array<{ id: string; outcome: string; detail: string | null }> =>
  testDb().prepare("SELECT id, outcome, detail FROM deliveries WHERE tool = 'imessage_send' ORDER BY rowid").all() as never;
const ask = (id: string): { state: string; result_delivery_id: string | null } =>
  testDb().prepare('SELECT state, result_delivery_id FROM work WHERE id = ?').get(id) as never;
const calls = (): string[] => fs.readFileSync(LOG, 'utf8').trim().split('\n');

function requestByIMessage(): string {
  testDb().prepare('INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, ?, ?)').run('conv-im', AGENT, 'imessage', PERSON);
  const id = claimedAsk('m-im', 'conv-im', 7);
  pickedUp(AGENT, 7);
  endTurnContext(AGENT);
  const turn = openTurnContext(AGENT);
  turn.turnNumber = 7;
  turn.root = { kind: 'ask', id: 'm-im', sourceMessageId: 'm-im', conversationId: 'conv-im' };
  return id;
}

const send = (args: Record<string, unknown>) => executeTool(AGENT, { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, ...args } });

beforeEach(() => {
  freshReplyDb(runMigrations);
  setApproved([PERSON]);
  fs.rmSync(LOG, { force: true });
});

describe('a tool send with a missed file', () => {
  it('words and a file that does not go: the words go once, one delivered row names the file, the request is closed', async () => {
    const id = requestByIMessage();
    await send({ message: 'The roof photo.', attachments: [files.missed] });
    expect(calls().filter((c) => c.includes('--text'))).toHaveLength(1);
    expect(rows()).toMatchObject([{ outcome: 'delivered', detail: expect.stringContaining('attachment missed.png not sent') }]);
    expect(ask(id)).toEqual({ state: 'done', result_delivery_id: rows()[0].id });
  });

  it('two files and no words, one does not go: one delivered row, the request is closed', async () => {
    const id = requestByIMessage();
    await send({ message: '', attachments: [files.went, files.missed] });
    expect(rows()).toMatchObject([{ outcome: 'delivered', detail: expect.stringContaining('attachment missed.png not sent') }]);
    expect(ask(id).state).toBe('done');
  });

  it('control: a single file that does not go and no words: one failed row, the request stays open', async () => {
    const id = requestByIMessage();
    await send({ message: '', attachments: [files.missed] });
    expect(rows()).toMatchObject([{ outcome: 'failed' }]);
    expect(ask(id).state).toBe('claimed');
  });
});
