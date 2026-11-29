// The agent's own iMessage with a blank message and no file is refused: nothing is sent, no row is written, and the
// request it would have answered stays open. Driven through executeTool, with a stand-in `imsg` that logs each call.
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

beforeAll(() => {
  plantImsg(`echo "$*" >> "${LOG}"\nexit 0`, IMSG);
  process.env.PATH = `${path.dirname(IMSG)}:${ORIGINAL_PATH}`;
});
afterAll(() => { process.env.PATH = ORIGINAL_PATH; });

beforeEach(() => {
  freshReplyDb(runMigrations);
  setApproved([PERSON]);
  fs.rmSync(LOG, { force: true });
});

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

describe('an iMessage with nothing in it', () => {
  for (const message of ['', '   ']) {
    it(`is refused for message ${JSON.stringify(message)}: nothing sent, no row, the request stays open`, async () => {
      const id = requestByIMessage();
      const out = await executeTool(AGENT, { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, message } });
      expect(JSON.stringify(out)).toContain('iMessage NOT sent - the message is empty');
      expect(fs.existsSync(LOG), 'imsg never ran').toBe(false);
      expect(testDb().prepare('SELECT COUNT(*) AS n FROM deliveries').get()).toEqual({ n: 0 });
      expect((testDb().prepare('SELECT state FROM work WHERE id = ?').get(id) as { state: string }).state).toBe('claimed');
    });
  }
});
