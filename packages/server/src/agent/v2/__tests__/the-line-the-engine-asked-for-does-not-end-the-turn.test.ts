// Whole turns of a slow model: its first answer takes 40 seconds, it passes over the first hint, and the engine sends its next
// calls back for one line to the person. It then writes the line alone, and nothing more unless it is asked.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => './helpers/scripted-turn.js');
vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../model.js', async (orig) => (await import(H)).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => (await import(H)).toolsMock(await orig()));
vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());

import { installJudgment } from '../../decision-hooks.js';
import { db, model, toolsRun } from './helpers/scripted-turn.js';
import { call, deliverAll, FIRST, openDesk, ownerSays, requestState, results, turn, writes } from '../../../work/__tests__/helpers/contact-desk.js';

const LINE = 'On it, checking the mails now.', ANSWER = 'It is m027.txt.';
const look = call('file_list', { path: '/tmp/mails' }), read = call('file_read', { path: '/tmp/mails/m027.txt' });
const write = call('file_write', { path: '/tmp/out.txt', content: 'm027.txt' });
const slow = (step: typeof look) => ({ ...step, during: () => vi.setSystemTime(Date.now() + 40_000) });

const said = () => db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND content NOT LIKE '[{%' ORDER BY seq").pluck().all();
const texted = () => db().prepare("SELECT json_extract(payload_json, '$.text') FROM deliveries WHERE tool IN ('engine-ack', 'auto-route') ORDER BY rowid").pluck().all();
const asks = () => (db().prepare("SELECT content FROM messages WHERE role = 'system' AND content LIKE '%has from you since%'").pluck().all() as string[]);
const heldCalls = () => results().filter((r) => r.includes('Write your one line to them first')).length;
const judged: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  openDesk();
  judged.length = 0;
  installJudgment(async (purpose) => { judged.push(purpose); return null; });
});
afterEach(() => { vi.useRealTimers(); });

it('the line reaches the person at once, and the held work is then done and answered', async () => {
  const id = await ownerSays('Which mail confirms my booking? Write its name to a file.');
  let atTheAsk: unknown[] = [];
  await turn(slow(look), read, write, { content: LINE }, { ...write, during: () => { atTheAsk = said(); } }, { content: ANSWER });
  expect(atTheAsk).toEqual([LINE]);
  expect(toolsRun).toEqual(['file_list', 'file_read', 'file_write']);
  expect([said(), model.calls.length, heldCalls(), requestState(id)]).toEqual([[LINE, ANSWER], 6, 1, 'done']);
  expect(asks()).toHaveLength(1);
  expect(asks()[0]).toContain('did not run');
  expect(judged.filter((p) => p === 'reply_claims')).toHaveLength(2);   // the line and the answer, each once
});

it('a go-ahead taken for a mere thank-you is worked on all the same', async () => {
  await ownerSays('Which mail confirms my booking?');
  await turn({ content: 'I can look through the mails and write the name to a file.' });
  installJudgment(async (_purpose, a) => Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === 'declined'])));
  await ownerSays('Yes, that is fine.');
  await turn(slow(look), read, write, { content: LINE }, write, { content: ANSWER });
  expect(toolsRun).toEqual(['file_list', 'file_read', 'file_write']);
  expect(said().slice(1)).toEqual([LINE, ANSWER]);
});

it('by iMessage the line and the answer each go once, in that order and without the mood mark', async () => {
  writes('text', 'Which mail confirms my booking?', FIRST);
  await turn(slow(look), read, write, { content: `((mood: focused)) ${LINE}` }, write, { content: ANSWER });
  deliverAll();
  expect([texted(), requestState('text')]).toEqual([[LINE, ANSWER], 'done']);
});

const judgedAs = (claims: Record<string, string>) => installJudgment(async (purpose, a) => (purpose !== 'reply_claims' ? null
  : Object.fromEntries(Object.keys(a.questions).map((k) => [k, claims[k] === (a.state as { reply: string }).reply]))));

it.each(['dashboard', 'text'])('a line that claims a save nobody made is held, and only the corrected line reaches the person (%s)', async (by) => {
  const claim = 'I saved it in my notes.';
  judgedAs({ claims_saved_or_written: claim });
  const id = by === 'text' ? 'text' : await ownerSays('Which mail confirms my booking?');
  if (by === 'text') writes('text', 'Which mail confirms my booking?', FIRST);
  await turn(slow(look), read, write, { content: claim }, { content: LINE }, write, { content: ANSWER });
  deliverAll();
  expect([said(), model.calls.length, toolsRun.length, requestState(id)]).toEqual([[LINE, ANSWER], 7, 3, 'done']);
  if (by === 'text') expect(texted()).toEqual([LINE, ANSWER]);
});

it('a line read as a promise to start is not held for it: the work goes on', async () => {
  judgedAs({ only_promises_to_start: LINE, promises_later_follow_up: LINE });
  await ownerSays('Which mail confirms my booking?');
  await turn(slow(look), read, write, { content: LINE }, write, { content: ANSWER });
  expect([said(), model.calls.length, asks().length]).toEqual([[LINE, ANSWER], 6, 1]);
  expect(db().prepare("SELECT COUNT(*) FROM messages WHERE role = 'system' AND content LIKE '[System%'").pluck().get()).toBe(0);
});

it('words that were the whole answer stand: the agent adds nothing, and the request is closed as after any start line', async () => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(slow(look), read, write, { content: ANSWER }, { content: '[no-reply]' }, { content: 'one more' });
  expect([said(), model.calls.length, requestState(id)]).toEqual([[ANSWER], 5, 'abandoned']);
});

it('an agent that says nothing more leaves the request open, not answered', async () => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(slow(look), read, write, { content: LINE });
  expect([said(), model.calls.length, asks().length, requestState(id)]).toEqual([[LINE], 5, 1, 'open']);
});

it('a line written beside the calls made again costs nothing more, and is texted without the mood mark', async () => {
  writes('text', 'Which mail confirms my booking?', FIRST);
  await turn(slow(look), read, write, { ...write, content: `((mood: focused)) ${LINE}` }, { content: ANSWER });
  deliverAll();
  expect([texted(), model.calls.length, asks().length, requestState('text')]).toEqual([[LINE, ANSWER], 5, 0, 'done']);
});

it('an answer written after the first hint, with no call held, is the answer', async () => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(slow(look), { content: ANSWER }, { content: 'one more' });
  expect([said(), model.calls.length, asks().length, requestState(id)]).toEqual([[ANSWER], 2, 0, 'done']);
});

it('a turn that never reaches 30 seconds is held for nothing and asked nothing', async () => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(look, read, { content: ANSWER }, { content: 'one more' });
  expect(db().prepare("SELECT COUNT(*) FROM messages WHERE role = 'system' AND content LIKE '[Engine%'").pluck().get()).toBe(0);
  expect([said(), toolsRun, model.calls.length, heldCalls(), requestState(id)]).toEqual([[ANSWER], ['file_list', 'file_read'], 3, 0, 'done']);
});
