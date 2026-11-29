// The agent's own imessage_send through executeTool, answering a claimed iMessage request, with a stand-in imsg that
// logs each call. A test file still mocks the database, ws, platform and bridge status itself (vi.mock hoists), and
// imports '../../tools/cat/comms.js' before this file so the tool binds to the faked bridge status.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { executeTool } from '../../../tools/index.js';
import { runMigrations } from '../../../../db/migrations.js';
import { homeDir } from '../../../../home.js';
import { plantImsg } from '../../../../services/__tests__/imsg-stand-in.js';
import { openTurnContext, endTurnContext } from '../../../turn-context.js';
import { freshReplyDb, setApproved, testDb, AGENT, PERSON } from './reply-sender.js';
import { claimedAsk } from './owner-stop.js';
import { pickedUp } from './live-turn.js';

const LOG = path.join(homeDir(), 'imsg-calls');

/** Plants the logging stand-in (then `more` runs) for the file, and a fresh database before each test. */
export function imsgToolWorld(more = 'exit 0'): void {
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  const original = process.env.PATH;
  beforeAll(() => {
    plantImsg(`echo "$*" >> "${LOG}"\n${more}`, imsg);
    process.env.PATH = `${path.dirname(imsg)}:${original}`;
  });
  afterAll(() => { process.env.PATH = original; });
  beforeEach(() => { freshReplyDb(runMigrations); setApproved([PERSON]); fs.rmSync(LOG, { force: true }); });
}

/** Every imsg call so far, one line each. */
export const imsgCalls = (): string[] => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n') : []);

/** A request by iMessage from PERSON, claimed by turn 7, which is the live turn; returns its id. */
export function requestByIMessage(): string {
  testDb().prepare('INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES (?, ?, ?, ?)').run('conv-im', AGENT, 'imessage', PERSON);
  const id = claimedAsk('m-im', 'conv-im', 7);
  pickedUp(AGENT, 7);
  endTurnContext(AGENT);
  const turn = openTurnContext(AGENT);
  turn.turnNumber = 7;
  turn.root = { kind: 'ask', id: 'm-im', sourceMessageId: 'm-im', conversationId: 'conv-im' };
  return id;
}

export const imessageSend = (args: Record<string, unknown>) =>
  executeTool(AGENT, { id: 'call-im', name: 'imessage_send', arguments: { recipient: PERSON, ...args } });

export const askState = (id: string): { state: string; result_delivery_id: string | null } =>
  testDb().prepare('SELECT state, result_delivery_id FROM work WHERE id = ?').get(id) as never;
