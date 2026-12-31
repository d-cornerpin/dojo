// A contact asks at one address, the agent answers with a send tool at another address of the same contact and says no
// more: the request is answered, and the message stays filed where it was sent. The agent is scripted; a stand-in sends.
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => '../../agent/v2/__tests__/helpers/scripted-turn.js');
vi.mock('../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../agent/model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../agent/runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../tracker/pm-agent.js', async (orig) => ({ ...(await orig<object>()), armDebouncedReview: vi.fn() }));
vi.mock('../../services/imessage-bridge.js', async (orig) => {
  const real = await orig<typeof import('../../services/imessage-bridge.js')>();
  return { ...real, getIMBridgeStatus: () => ({ ...real.getIMBridgeStatus(), running: true, enabled: true, connected: true }) };
});
vi.mock('../../logger.js', async () => (await import(H)).loggerMock());

import '../../agent/tools/cat/comms.js';   // first, so that the send tool reads the bridge's status above
import { db, forcedCalls, model } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { homeDir } from '../../home.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { call, count, FIRST, openDesk, OWNER_PHONE, requestState, results, SECOND, turn, writes } from './helpers/contact-desk.js';

const text = (to: string) => call('imessage_send', { recipient: to, message: 'The total was forty.' });
const oneContact = (...phones: string[]) => db().prepare("INSERT INTO contacts (id, display_name, phones) VALUES ('c1', 'First', ?)").run(JSON.stringify(phones));
const filedWith = () => db().prepare("SELECT c.counterparty_id FROM deliveries d JOIN conversations c ON c.id = d.conversation_id WHERE d.tool = 'imessage_send'").pluck().all();
const gaveUp = () => count("deliveries WHERE tool = 'gave-up'");

beforeEach(() => {
  openDesk();
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
});
afterEach(() => { vi.unstubAllEnvs(); });

it('an answer at another address of the same contact ends the request, with nothing more asked or said', async () => {
  oneContact(FIRST, SECOND);
  writes('ask', 'What was the total?');
  await turn(text(SECOND), { content: '' });
  expect([requestState('ask'), forcedCalls(), gaveUp(), filedWith()], results().join(' ')).toEqual(['done', 0, 0, [SECOND]]);
  expect(results().join(' ')).toContain('This is the person this turn is talking to');
});

it('a short line after it still goes where they asked, and is not held', async () => {
  oneContact(FIRST, SECOND);
  writes('ask', 'What was the total?');
  await turn(text(SECOND), { content: 'Sent to your other phone.' });
  expect(db().prepare("SELECT recipient_id, json_extract(payload_json, '$.text') FROM deliveries WHERE tool = 'auto-route'").raw().all()).toEqual([[FIRST, 'Sent to your other phone.']]);
  expect(count("deliveries WHERE tool = 'auto-route'") + model.calls.length).toBe(3);
});

it('a message to somebody else is no answer: the reply is still asked for', async () => {
  oneContact(FIRST);
  writes('ask', 'What was the total?');
  await turn(text(SECOND), { content: '' });
  expect([requestState('ask') === 'done', forcedCalls(), filedWith()], results().join(' ')).toEqual([false, 1, [SECOND]]);
});

it.each([['they wrote from', FIRST], ['the answer went to', SECOND]])('an address on two contacts\' cards, the one %s, names nobody: the reply is still asked for', async (_which, shared) => {
  oneContact(FIRST, SECOND);
  db().prepare("INSERT INTO contacts (id, display_name, phones) VALUES ('c2', 'Second', ?)").run(JSON.stringify([shared]));
  writes('ask', 'What was the total?');
  await turn(text(SECOND), { content: '' });
  expect([requestState('ask') === 'done', forcedCalls()], results().join(' ')).toEqual([false, 1]);
});

it('a message to the owner on a contact\'s turn is no answer to the contact', async () => {
  oneContact(FIRST, SECOND);
  writes('ask', 'What was the total?');
  await turn(text(OWNER_PHONE), { content: '' });
  expect([requestState('ask') === 'done', forcedCalls()], results().join(' ')).toEqual([false, 1]);
});
