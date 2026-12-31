// A message that landed while the answer before it was being written is served on its own turn. When the agent ends that
// turn silent, it is asked once, with the answer the person has quoted; a second silence settles the request.
// Only a message written after a hold has the held request served again.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../services/imessage-run.js', async (orig) => ({ ...(await orig<object>()), getImsgPath: () => '/x/imsg', runMessagesProgram: async () => '' }));
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
/** What arrives while the engine makes the turn ready, before the agent begins to read. */
const whileGettingReady = vi.hoisted(() => ({ now: null as null | (() => void) }));
vi.mock('../classifiers/inbound-routing.js', async (orig) => ({ ...(await orig<object>()), inboundIsWork: async () => false }));
vi.mock('../steps/pre-call-gates/context-gates.js', async (orig) => {
  const real = await orig<typeof import('../steps/pre-call-gates/context-gates.js')>();
  return { ...real, runContextGates: async (...a: Parameters<typeof real.runContextGates>) => { const arrive = whileGettingReady.now; whileGettingReady.now = null; arrive?.(); return real.runContextGates(...a); } };
});
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { deliverDueReplies } from '../channel-sender.js';
import { recordInboundMeta } from '../inbound-channel.js';
import { nextOwed } from '../owed.js';
import { runV2Turn } from '../loop.js';
import { endRequest, waitForOwner } from '../../browser/handoff.js';
import { turnContext } from '../../turn-context.js';
import { AGENT, cards, db, freshDesk, model } from './helpers/scripted-turn.js';

type Door = 'voice' | undefined;
type Script = typeof model.script;
const write = (text: string, door: Door): void => { void submitUserMessage(AGENT, text, undefined, door); };
const SILENCE = { content: '[no-reply]' };
const FIRST = 'I will repaint the shed green on Friday.';
/** Every step the engine put to the agent, in order. */
const steers: string[] = [];
const noting = (step: Script[number]): Script[number] => ({ ...step, during: () => {
  steers.push(...turnContext(AGENT)!.state!.steerQueue.fired.map((e) => e.content)); step.during?.();
} });
/** Serves what is owed until nothing is; the turns it took. */
async function serveAll(): Promise<number> {
  let turns = 0;
  for (; nextOwed(AGENT).length > 0 && turns < 14; turns++) await runV2Turn(AGENT);
  return turns;
}
/** The first message is answered; `late` lands while that answer is being written. */
async function answeredWhile(late: string[], door: Door): Promise<void> {
  write('Please repaint the shed.', door);
  model.script.push({ content: FIRST, during: () => late.forEach((t) => write(t, door)) });
  await runV2Turn(AGENT);
  model.calls.length = 0;
}
const stateOf = (text: string): string => (db().prepare("SELECT w.state AS s FROM work w JOIN messages m ON m.id = w.root_id WHERE w.kind = 'ask' AND m.content LIKE ?").get(`%${text}%`) as { s: string }).s;
const said = (): string[] => (db().prepare("SELECT content AS c FROM messages WHERE role = 'assistant' ORDER BY seq").all() as Array<{ c: string }>).map((r) => r.c);

beforeEach(() => { freshDesk(runMigrations); steers.length = 0; });

describe.each<[string, Door]>([['spoken', 'voice'], ['typed', undefined]])('a %s message that landed while the answer was written', (_name, door) => {
  it('met with silence is asked about once, with the answer quoted, and a second silence settles it', async () => {
    await answeredWhile(['the green one, on Friday.'], door);
    model.script.push(SILENCE, noting(SILENCE));
    expect(await serveAll()).toBe(1);
    expect(model.calls).toHaveLength(2);
    expect(steers.filter((s) => s.includes(FIRST))).toHaveLength(1);
    expect(stateOf('the green one')).toBe('abandoned');
    expect([cards(), said()]).toEqual([[], [FIRST]]);
  });

  it('and another beside it cost one turn and one question each, and no notice', async () => {
    await answeredWhile(['the green one.', 'on Friday.'], door);
    model.script.push(SILENCE, SILENCE, SILENCE, SILENCE);
    expect(await serveAll()).toBe(2);
    expect(model.calls).toHaveLength(4);
    expect([stateOf('the green one'), stateOf('on Friday.'), cards()]).toEqual(['abandoned', 'abandoned', []]);
  });

  it('that asks something else is answered once the agent is asked', async () => {
    await answeredWhile(['What does the ladder cost?'], door);
    model.script.push(SILENCE, noting({ content: 'The ladder costs forty.' }));
    expect(await serveAll()).toBe(1);
    expect(steers.some((s) => s.includes(FIRST))).toBe(true);
    expect(said()).toEqual([FIRST, 'The ladder costs forty.']);
    expect(stateOf('ladder')).toBe('done');
  });

  it('is not settled by an empty reply to that question', async () => {
    await answeredWhile(['What does the ladder cost?'], door);
    expect(await serveAll()).toBe(1);
    expect(stateOf('ladder')).toBe('blocked');
  });
});

it.each<[string, Script]>([['[no-reply]', [SILENCE]], ['nothing', [{}, {}, SILENCE]]])('words written beside a tool call on that turn are its answer when %s follows', async (_name, after) => {
  await answeredWhile(['What does the ladder cost?'], 'voice');
  model.script.push({ content: 'The ladder costs forty.', toolCalls: [{ id: 'c1', name: 'get_current_time', arguments: {} }] }, ...after);
  expect(await serveAll()).toBe(1);
  expect([said().at(-1), stateOf('ladder')]).toEqual(['The ladder costs forty.', 'done']);
});

it('a request whose helper has answered is never settled by silence: the helper\'s answer is still owed', async () => {
  await answeredWhile(['What does the ladder cost?'], undefined);
  const id = db().prepare("SELECT w.id FROM work w JOIN messages m ON m.id = w.root_id WHERE m.content LIKE '%ladder%'").pluck().get() as string;
  db().prepare('UPDATE work SET remaining_children = 0 WHERE id = ?').run(id);
  db().prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, parent_id, result_delivery_id, opened_at, updated_at, closed_at)
    VALUES ('piece-1', 'ask', 'agent-helper', 'agent', 'a2a_thread', 'thread-1', 'done', 'QUESTION', 0, 0, 'Price the ladder', ?, (SELECT id FROM deliveries LIMIT 1), ?, ?, ?)`).run(id, Date.now(), Date.now(), Date.now());
  model.script.push(SILENCE, noting(SILENCE));
  await runV2Turn(AGENT);
  expect(steers.some((t) => t.includes(FIRST))).toBe(false);
  expect(stateOf('ladder')).not.toBe('abandoned');
});

it('what a turn of its own said, when the request is owed again, is not quoted as its answer', async () => {
  await answeredWhile([], undefined);
  write('What does the ladder cost?', undefined);
  model.script.push({ content: 'I will ask the shop.' });
  await runV2Turn(AGENT);
  db().prepare("UPDATE work SET state = 'open', closed_at = NULL, claimed_by_turn = NULL, result_delivery_id = NULL WHERE root_id = (SELECT id FROM messages WHERE content LIKE '%ladder%')").run();
  model.script.push(SILENCE, noting(SILENCE));
  await runV2Turn(AGENT);
  expect(steers.some((t) => t.includes('ask the shop'))).toBe(false);
  expect(stateOf('ladder')).toBe('blocked');
});

it('the same answer written again when asked is not sent twice, and the silence after it settles the request', async () => {
  await answeredWhile(['the green one.'], 'voice');
  model.script.push(SILENCE, { content: FIRST }, SILENCE);
  expect(await serveAll()).toBe(1);
  expect([said(), stateOf('the green one'), cards()]).toEqual([[FIRST], 'abandoned', []]);
});

it('a turn started by the return of the browser is owed its result: another message\'s answer is not quoted', async () => {
  write('Book the ferry for Sunday.', undefined);
  model.script.push(
    { toolCalls: [{ id: 'c1', name: 'get_current_time', arguments: {} }], during: () => { waitForOwner({ agentId: AGENT, active: null } as never, 'Enter the code'); } },
    { content: 'Please enter the code in the browser.' },
  );
  await runV2Turn(AGENT);
  write('What does the ladder cost?', undefined);
  model.script.push({ content: 'Forty.' });
  await runV2Turn(AGENT);
  endRequest(AGENT, 'returned');
  model.script.push(SILENCE, noting({ content: 'The ferry is booked.' }));
  await runV2Turn(AGENT);
  expect(steers.filter((s) => s.includes('the owner returned the browser and needs the result'))).toHaveLength(1);
  expect(steers.some((s) => s.includes('Forty.'))).toBe(false);
  expect(said().at(-1)).toBe('The ferry is booked.');
});

it('a long answer is quoted cut', async () => {
  const long = `Friday. ${['primer', 'sanding', 'the door', 'the north wall', 'the south wall', 'the gutter', 'the hinges'].map((w, i) => `Hour ${i + 1} goes to ${w}.`).join(' ')}`;
  write('Please repaint the shed.', undefined);
  model.script.push({ content: long, during: () => write('the green one.', undefined) });
  await runV2Turn(AGENT);
  model.script.push(SILENCE, noting(SILENCE));
  await serveAll();
  const asked = steers.find((s) => s.includes('Friday.'))!;
  expect(asked).toContain('…"');
  expect(asked).not.toContain('the hinges');
});

it('a text that landed while the queued answer was written is asked about with that answer once it has gone', async () => {
  const sender = '+12025550142';
  const setting = db().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)');
  setting.run('imessage_enabled', 'true');
  setting.run('imessage_approved_senders', JSON.stringify([{ address: sender, name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
  clearPlatformConfigCache();
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: sender });
  const text = (id: string, content: string): void => {
    insertInboundMessageIfAbsent({ id, agentId: AGENT, role: 'user', content, conversationId, channel: 'imessage', senderId: sender, authorized: true });
    recordInboundMeta(id, { channel: 'imessage', accountKind: 'agent', authorized: true, sender, recipientAddress: sender, relation: 'owner', chatType: 'dm' });
  };
  text('in-1', 'Please repaint the shed.');
  model.script.push({ content: FIRST, during: () => text('in-2', 'the green one, on Friday.') });
  await runV2Turn(AGENT);
  await vi.waitFor(async () => { await deliverDueReplies(); expect(db().prepare("SELECT outcome FROM deliveries WHERE tool = 'auto-route'").pluck().get()).toBe('delivered'); });
  model.calls.length = 0;
  model.script.push(SILENCE, noting(SILENCE));
  expect(await serveAll()).toBe(1);
  expect(steers.filter((s) => s.includes(FIRST))).toHaveLength(1);
  expect([model.calls.length, stateOf('the green one'), cards()]).toEqual([2, 'abandoned', []]);
});

describe('a person with no answer since they wrote', () => {
  it('spoken: keeps the four serves and the line, though an earlier message was answered', async () => {
    await answeredWhile([], 'voice');
    write('What does the ladder cost?', 'voice');
    model.script.push(...Array<Script[number]>(12).fill(SILENCE));
    expect(await serveAll()).toBe(4);
    expect(model.calls).toHaveLength(4);
    expect([stateOf('ladder'), cards().length]).toEqual(['blocked', 1]);
  });

  it('typed: is owed the required reply, with nothing quoted', async () => {
    await answeredWhile([], undefined);
    write('What does the ladder cost?', undefined);
    model.script.push(SILENCE, noting(SILENCE));
    expect(await serveAll()).toBe(1);
    expect(steers.some((s) => s.includes('is waiting for your answer') && !s.includes(FIRST))).toBe(true);
    expect([stateOf('ladder'), cards().length]).toEqual(['blocked', 1]);
  });
});

describe('a held request', () => {
  const lifted = (): number => (db().prepare("SELECT COUNT(*) AS n FROM work_events WHERE kind = 'transition' AND json_extract(payload, '$.reason') = 'the person wrote again'").get() as { n: number }).n;

  it('is lifted by a message that a turn already running takes up', async () => {
    write('What does the ladder cost?', 'voice');
    write('And who has the key?', 'voice');
    model.script.push(...Array<Script[number]>(4).fill(SILENCE));
    while (stateOf('ladder') !== 'blocked') await runV2Turn(AGENT);
    whileGettingReady.now = () => write('Hello?', 'voice');
    model.script.push({ content: 'The neighbour has it, and hello.' });
    await runV2Turn(AGENT);
    expect([stateOf('the key'), stateOf('Hello?'), lifted()]).toEqual(['done', 'done', 1]);
  });

  it('is not lifted by the serve of a message written before the hold, only by one written after it', async () => {
    write('What does the ladder cost?', 'voice');
    write('And who has the key?', 'voice');
    model.script.push(...Array<Script[number]>(20).fill(SILENCE));
    expect(await serveAll()).toBe(8);
    expect([stateOf('ladder'), stateOf('the key'), lifted()]).toEqual(['blocked', 'blocked', 0]);
    write('Hello?', 'voice');
    model.script.length = 0;
    model.script.push({ content: 'Hello, I am here.' });
    await runV2Turn(AGENT);
    expect(lifted()).toBe(2);
  });
});
