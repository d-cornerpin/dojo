import { it, expect, vi, beforeEach } from 'vitest';

const kit = { db: null as unknown };
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), insertMessageIfAbsent: vi.fn(), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => kit.db }));

import { endTurn, fakeDb, modelSays, steered } from './post-call-kit.js';
import { installJudgment } from '../../../../decision-hooks.js';
import { LARGEST_TURN_CALL } from '../../../../decide.js';
import '../../../../tools/definitions.js';
import '../../../../../tools/unified-read.js';

const reply = "I couldn't find it. I asked the owner.";
const yes = { gives_up_on_request: true };
beforeEach(() => { kit.db = fakeDb; modelSays(yes); });

it.each(['calendar_agenda', 'contact_search', 'file_search', 'web_search', 'history_search'])
('offers another look after %s, regardless of the read category', async (name) => {
  expect(steered(await endTurn(reply, [{ name }]))).toContain('one-more-look');
});

it('uses one judgment for all eleven questions when the turn put one to the owner, names what the turn did, and accepts the same reply on the next pass', async () => {
  const asks: string[][] = [];
  installJudgment(async (_q, a) => { asks.push(Object.keys(a.questions)); return 'gives_up_on_request' in a.questions ? yes : {}; });
  const reads = [
    { name: 'vault_search', content: 'private result' }, { name: 'email_search', content: 'More may match in [owner Gmail]: this search reads at most 5.', arguments: { query: 'secret' } },
    { name: 'raise' }, { name: 'work_open', arguments: { kind: 'commitment' } },
  ];
  const asksOwner = { prepare: () => ({ all: () => [], get: (...bound: unknown[]) => (bound[3] === 1 ? {} : undefined), run: () => ({ changes: 0 }) }) };
  const first = await endTurn(reply, reads, undefined, {}, { db: asksOwner });
  expect(asks).toHaveLength(1);
  expect(asks[0]).toHaveLength(LARGEST_TURN_CALL.questions);
  const note = first.state.steerQueue.fired.find((e) => e.floor === 'one-more-look')?.content;
  expect(note).toContain('email_search (1 call, 0 failed)');
  expect(note).toContain('vault_search (1 call, 0 failed)');
  expect(note).not.toMatch(/private result|secret/);
  const next = await endTurn(reply, reads, first.state.steerQueue);
  expect(steered(next).filter((f) => f === 'one-more-look')).toHaveLength(1);
  expect(asks.at(-1)).not.toContain('gives_up_on_request');
});

it('offers no extra pass at a checkpoint', async () => {
  modelSays(null);
  const first = await endTurn('The total is $42.');
  modelSays(yes);
  const out = await endTurn(reply, [], undefined, {}, {}, { ...first.state, toolCallsExecutedThisTurn: 200, steerQueue: { pending: [], fired: [], seq: 0 } });
  expect(steered(out)).not.toContain('one-more-look');
});

it('never says nothing was tried when the look went through a tool that is not a plain read', async () => {
  const out = await endTurn(reply, [{ name: 'shell_exec' }, { name: 'contact_search' }, { name: 'pdf_read', isError: true }]);
  expect(out.state.steerQueue.fired[0].content).toContain('Tool calls this turn: shell_exec (1 call, 0 failed), contact_search (1 call, 0 failed), pdf_read (1 call, 1 failed).');
});

it('reports calls and failures after two different searches', async () => {
  const out = await endTurn(reply, [{ name: 'email_search' }, { name: 'email_search', isError: true }]);
  expect(steered(out)).toContain('one-more-look');
  expect(out.state.steerQueue.fired[0].content).toContain('email_search (2 calls, 1 failed)');
});

it('does not guess intent from words like cancel and stop, including with no reads', async () => {
  const out = await endTurn(reply, [], undefined, {}, { personSaid: 'When did we cancel? Which stop is it near?' });
  expect(steered(out)).toContain('one-more-look');
  expect(out.state.steerQueue.fired[0].content).toContain('Tool calls this turn: none');
});

it.each([null, {}, { gives_up_on_request: false }])('no steer on an absent, unsure or negative verdict (%j)', async (verdict) => {
  modelSays(verdict);
  expect(steered(await endTurn(reply, []))).not.toContain('one-more-look');
});

it.each([
  ['engine', {}, { isEngineTurn: true }],
  ['voice', {}, { latestUserSource: 'voice' }],
  ['phone', {}, { inboundChannel: 'phone' }],
  ['job', { servedJob: 'job-1' }, {}],
  ['agent', { kind: 'a2a' }, { isA2ATurn: true }],
] as const)('omits the question on a %s turn', async (_, turn, over) => {
  const out = await endTurn(reply, [], undefined, turn, over);
  expect(steered(out)).not.toContain('one-more-look');
});
