// Whole turns of a slow model whose calls were sent back for one line to the person. Its next call never runs either; then it
// writes the line alone. That line is not the answer: the turn goes on, and the work is done.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolCall } from '@dojo/shared';

const H = vi.hoisted(() => './helpers/scripted-turn.js');
vi.mock('../../../db/connection.js', async () => (await import(H)).connectionMock());
vi.mock('../../model.js', async (orig) => (await import(H)).modelMock(await orig()));
// A call on a /tmp path is scripted to work; the real door answers every other one.
vi.mock('../../tools/index.js', async (orig) => {
  const real = await orig<{ executeTool: (agentId: string, tc: ToolCall) => Promise<unknown> }>();
  const scripted = (await import(H)).toolsMock(real);
  return { ...scripted, executeTool: (agentId: string, tc: ToolCall) => (String(tc.arguments.path).startsWith('/tmp/') ? scripted : real).executeTool(agentId, tc) };
});
vi.mock('../../runtime.js', async () => (await import(H)).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import(H)).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import(H)).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import(H)).loggerMock());

import { installJudgment } from '../../decision-hooks.js';
import { db, toolsRun } from './helpers/scripted-turn.js';
import { call, deliverAll, FIRST, openDesk, ownerSays, requestState, results, turn, writes } from '../../../work/__tests__/helpers/contact-desk.js';

const LINE = 'On it, checking the mails now.', ANSWER = 'It is m027.txt.';
const look = () => call('file_list', { path: '/tmp/mails' }), read = () => call('file_read', { path: '/tmp/mails/m027.txt' }), write = () => call('file_write', { path: '/tmp/out.txt', content: 'm027.txt' });
const noSuchTool = () => call('exec.exec', { argv: ['ls', '/tmp/mails'] });
const slow = (step: ReturnType<typeof call>) => ({ ...step, during: () => vi.setSystemTime(Date.now() + 40_000) });
const said = () => db().prepare("SELECT content FROM messages WHERE role = 'assistant' AND content NOT LIKE '[{%' ORDER BY seq").pluck().all();
const asks = () => db().prepare("SELECT COUNT(*) FROM messages WHERE role = 'system' AND content LIKE '%has from you since%'").pluck().get();

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); openDesk(); });
afterEach(() => { vi.useRealTimers(); });

it.each([
  ['a tool that does not exist', noSuchTool, 'does not exist'],
  ['a tool that was removed', () => call('tracker_clear_notes', { task_id: 't1' }), 'was removed'],
  ['arguments that are no JSON', () => call('file_read', { __malformed_args: '{"path": ' }), 'malformed JSON'],
  ['an address that is none', () => call('web_fetch', { url: 'no address' }), 'Invalid URL'],
  ['a Mac step without its key', () => call('mac_control', { action: 'press' }), 'Error: '],
  ['a send with no recipient', () => call('imessage_send', { message: 'Hello' }), 'needs a recipient'],
])('%s: the line goes out, then the work is done and answered', async (_what, never, answer) => {
  const id = await ownerSays('Which mail confirms my booking? Write its name to a file.');
  await turn(slow(look()), look(), read(), never(), { content: LINE }, read(), write(), { content: ANSWER });
  expect(db().prepare('SELECT COUNT(*) FROM messages WHERE instr(content, ?) > 0').pluck().get(answer)).toBe(1);
  expect(toolsRun).toEqual(['file_list', 'file_list', 'file_read', 'file_write']);
  expect([said(), asks(), requestState(id)]).toEqual([[LINE, ANSWER], 1, 'done']);
});

it('a call the engine had stopped as a repeat leaves it open too', async () => {
  const id = await ownerSays('Which mail confirms my booking? Write its name to a file.');
  await turn(slow(noSuchTool()), noSuchTool(), read(), noSuchTool(), noSuchTool(), noSuchTool(), { content: LINE }, read(), write(), { content: ANSWER });
  expect(results().at(5)).toContain('so the engine stopped it');
  expect(toolsRun).toEqual(['file_read', 'file_write']);
  expect([said(), asks(), requestState(id)]).toEqual([[LINE, ANSWER], 1, 'done']);
});

it('a call that ran and failed closes it: what the agent writes then is the answer', async () => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(slow(look()), look(), read(), call('file_read', { path: '/nowhere/mails/m027.txt' }), { content: 'There is no such mail.' }, { content: 'one more' });
  expect([said(), asks(), requestState(id)]).toEqual([['There is no such mail.'], 0, 'done']);
});

it.each([['the agent adds nothing', []], ['the agent says it again first', ['It is not there.']]])(
  'a true answer after a call that never ran is given once and ends the request, when %s', async (_how, again) => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(slow(look()), look(), read(), noSuchTool(), { content: 'It is not there.' }, ...again.map((content) => ({ content })), { content: '[no-reply]' });
  expect([said(), asks(), requestState(id)]).toEqual([['It is not there.'], 1, 'abandoned']);
});

it('by iMessage that answer goes out once too', async () => {
  writes('text', 'Which mail confirms my booking?', FIRST);
  await turn(slow(look()), look(), read(), noSuchTool(), { content: 'It is not there.' }, { content: 'It is not there.' }, { content: '[no-reply]' });
  deliverAll();
  expect(db().prepare("SELECT COUNT(*) FROM deliveries WHERE json_extract(payload_json, '$.text') = 'It is not there.'").pluck().get()).toBe(1);
  expect(requestState('text')).toBe('done');
});

it('once no tool runs any more, the question asks for the answer and not for the calls', async () => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(slow(noSuchTool()), noSuchTool(), read(), ...Array.from({ length: 5 }, noSuchTool), { content: LINE }, { content: 'I could not look.' });
  expect(db().prepare("SELECT COUNT(*) FROM messages WHERE content LIKE '%make those calls again%'").pluck().get()).toBe(0);
  expect([said(), asks(), requestState(id)]).toEqual([[LINE, 'I could not look.'], 1, 'done']);
});

it('and no call is sent back for a line then: the agent is told to answer', async () => {
  const id = await ownerSays('Which mail confirms my booking?');
  await turn(slow({ toolCalls: Array.from({ length: 7 }, noSuchTool).flatMap((c) => c.toolCalls) }), read(), read(), { content: 'I could not look.' });
  expect(results().filter((r) => r.includes('make the calls again'))).toEqual([]);
  expect([said(), asks(), requestState(id)]).toEqual([['I could not look.'], 0, 'done']);
});

it('a save claimed after a write that never ran is still held', async () => {
  const claim = 'I wrote it to the file.';
  installJudgment(async (purpose, a) => (purpose !== 'reply_claims' ? null
    : Object.fromEntries(Object.keys(a.questions).map((k) => [k, k === 'claims_saved_or_written' && (a.state as { reply: string }).reply === claim]))));
  await ownerSays('Which mail confirms my booking? Write its name to a file.');
  await turn(slow(look()), look(), read(), call('file_write', { __malformed_args: '{"path": ' }), { content: claim }, write(), { content: ANSWER });
  expect(said()).toEqual([ANSWER]);
});
