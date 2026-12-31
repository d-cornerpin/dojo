// While it answers a contact, the agent shows a picture. It is shown to the owner on the dashboard and never goes out
// with the reply to the contact, whatever way the agent asks the owner about it; a file for the contact goes with a send.
import fs from 'node:fs';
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
import { db } from '../../agent/v2/__tests__/helpers/scripted-turn.js';
import { homeDir } from '../../home.js';
import { plantImsg } from '../../services/__tests__/imsg-stand-in.js';
import { assign, call, FIRST, openDesk, OWNER_PHONE, raise, results, turn, writes } from './helpers/contact-desk.js';

const REPLY = 'One moment.';
let picture = '';
beforeEach(() => {
  openDesk();
  const imsg = path.join(homeDir(), '.dojo', 'bin', 'imsg');
  plantImsg('exit 0', imsg);
  vi.stubEnv('PATH', `${path.dirname(imsg)}:${process.env.PATH}`);
  picture = path.join(fs.mkdtempSync(path.join(homeDir(), 'shown-')), 'receipt.png');
  fs.writeFileSync(picture, 'PNGDATA');
  writes('ask', 'Which receipt is it?');
});
afterEach(() => { vi.unstubAllEnvs(); });

const show = (caption?: string) => call('show_to_user', { file_paths: [picture], ...(caption ? { caption } : {}) });
/** The words and files of each reply queued for the contact. */
const toContact = () => (db().prepare("SELECT payload_json FROM deliveries WHERE tool = 'auto-route'").pluck().all() as string[])
  .map((p) => JSON.parse(p) as { text: string; files?: string[] }).map((p) => [p.text, p.files ?? []]);
const onDashboard = () => (db().prepare("SELECT attachments FROM messages WHERE role = 'assistant' AND attachments LIKE '%receipt%'").pluck().all() as string[]).length;

it.each([
  ['a note on his dashboard', () => raise('Is this your receipt?')],
  ['a task for him', () => assign('Say whether this is your receipt')],
  ['a text to him', () => call('imessage_send', { recipient: OWNER_PHONE, message: 'Is this your receipt?' })],
])('the owner is asked by %s: the picture is on the dashboard and not in the reply', async (_way, ask) => {
  await turn(show(), ask(), { content: REPLY });
  expect([toContact(), onDashboard()], results().join(' ')).toEqual([[[REPLY, []]], 1]);
  expect(results().join(' ')).toContain('do not go to');
});

it('a picture shown beside the last words keeps its caption with it', async () => {
  await turn({ ...show('Is this your receipt?'), content: REPLY }, { content: '' });
  expect(toContact(), results().join(' ')).toEqual([[REPLY, []]]);
  expect(onDashboard()).toBe(1);
});

it('a picture for the contact goes with a send to them', async () => {
  await turn(call('imessage_send', { recipient: FIRST, message: 'This one.', attachments: [picture] }), { content: '[no-reply]' });
  expect(db().prepare("SELECT recipient_id, outcome FROM deliveries WHERE tool = 'imessage_send'").raw().all()).toEqual([[FIRST, 'delivered']]);
});
