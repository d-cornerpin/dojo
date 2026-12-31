// A message the running turn took up beside its first one, before its first model call, belongs to that turn: Take back
// is refused, Stop ends its request with the first, and the page is told. One that comes after that call still waits.
// Through the real chat, Take back and Stop routes and the real runtime; the models are stand-ins.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let whileJudging: (() => Promise<void>) | null = null;
let whileAnswering: (() => Promise<void>) | null = null;
const calls: string[] = [];
const frames: Array<{ type: string; messageIds?: string[] }> = [];

vi.mock('../../ws.js', async (orig) => {
  const real = await orig<typeof import('../../ws.js')>();
  return { ...real, broadcast: (e: Parameters<typeof real.broadcast>[0]) => { frames.push(e as never); return real.broadcast(e); } };
});
vi.mock('../../../memory/embeddings.js', async (orig) => ({ ...(await orig<object>()), queueEmbedding: () => {}, generateEmbedding: async () => new Float32Array([1, 0, 0, 0]) }));
vi.mock('../../../agent/decision-provider.js', async (orig) => ({ ...(await orig<object>()), getDecisionProvider: () => ({ baseUrl: 'http://127.0.0.1:9', model: 'stand-in', modelId: 'm-decide', providerId: 'p' }) }));
vi.mock('../../../agent/decide.js', async (orig) => ({
  ...(await orig<object>()),
  decide: async (_state: unknown, questions: Record<string, unknown>) => {
    if ('needs_several_steps' in questions) { const arrive = whileJudging; whileJudging = null; await arrive?.(); }
    return Object.fromEntries(Object.keys(questions).map((k) => [k, { type: 'noul', noul: k === 'answered' ? 1 : 0 }]));
  },
}));
vi.mock('../../../agent/model.js', async (orig) => ({
  ...(await orig<object>()),
  callModel: async (p: { purpose?: string; messages: unknown[]; onChunk?: (c: string) => void }) => {
    const base = { inputTokens: 1, outputTokens: 1, toolCalls: [], stopReason: 'end_turn' };
    if (p.purpose !== 'agent_turn') return { ...base, content: '' };
    calls.push(JSON.stringify(p.messages));
    const act = whileAnswering; whileAnswering = null;
    await act?.();
    const content = `Sounds good, number ${calls.length}.`;
    p.onChunk?.(content);
    return { ...base, content };
  },
}));

const box = await import('../../../scheduler/__tests__/helpers/missed-runs-box.js');
const { chatRouter } = await import('../chat.js');
const { agentsRouter } = await import('../agents.js');
const { parkJob } = await import('../../../work/job-continuation.js');
const { nextOwed } = await import('../../../agent/v2/owed.js');
await import('../../../agent/decision-ask.js');   // installed at boot
const { activeRuns, pendingWakeups } = await import('../../../agent/shared-state.js');

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let n = 0;
async function send(content: string): Promise<string> {
  const id = `${String(++n).padStart(8, '0')}-0000-4000-8000-000000000000`;
  const r = await chatRouter.request(`/${box.MAIN}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content, id }) });
  expect(r.status).toBe(200);
  return id;
}
const takeBack = async (id: string): Promise<{ status: number; error?: string }> => {
  const r = await chatRouter.request(`/${box.MAIN}/messages/${id}/take-back`, { method: 'POST' });
  return { status: r.status, error: (await r.json() as { error?: string }).error };
};
const stop = async (): Promise<string> =>
  ((await (await agentsRouter.request(`/${box.MAIN}/stop`, { method: 'POST' })).json()) as { data: { said: string } }).data.said;
/** Until nothing has run or waited for longer than the queued wake (0.5 s) and the owed clock (1 s) take. */
async function quiet(): Promise<void> {
  for (let since = Date.now(); Date.now() - since < 1_700; await wait(25)) if (activeRuns.size > 0 || pendingWakeups.size > 0) since = Date.now();
}
let from = { seq: 0, turn: 0 };
const all = (sql: string, ...args: unknown[]): unknown[] => box.db().prepare(sql).pluck().all(...args);
const turns = (): unknown[] => all('SELECT m.content FROM turns t LEFT JOIN messages m ON m.id = t.root_id WHERE t.turn_number > ? ORDER BY t.turn_number', from.turn);
const requests = (): unknown[] => all("SELECT w.state FROM work w JOIN messages m ON m.id = w.root_id WHERE w.kind = 'ask' AND m.seq > ? ORDER BY m.seq", from.seq);
const said = (): unknown[] => all("SELECT content FROM messages WHERE seq > ? AND role = 'assistant' AND content LIKE 'Sounds good%' ORDER BY seq", from.seq);
const toldThePage = (id: string): boolean => frames.some((f) => f.type === 'chat:taken_up' && f.messageIds?.includes(id));

beforeAll(() => {
  box.openBox();
  box.db().prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  box.db().prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'm', 'm', '["tools"]', 200000, 1)`).run();
  box.db().prepare("UPDATE agents SET model_id = 'm' WHERE id = ?").run(box.MAIN);
});
afterAll(() => { box.closeBox(); });
beforeEach(async () => {
  await quiet();
  calls.length = 0; frames.length = 0;
  whileJudging = whileAnswering = null;
  from = { seq: Number(all('SELECT COALESCE(MAX(seq), 0) FROM messages')[0]), turn: Number(all('SELECT COALESCE(MAX(turn_number), 0) FROM turns')[0]) };
});

/** Two messages in one turn: the second comes before the first model call, or both waited behind an earlier turn. */
const cameBeforeTheCall = async (during: (second: string) => Promise<void>): Promise<void> => {
  let second = '';
  whileJudging = async () => { second = await send('The green shed, I mean.'); };
  whileAnswering = () => during(second);
  await send('Which shed do I paint first?');
  await quiet();
};
const waitedTogether = async (during: (second: string) => Promise<void>): Promise<void> => {
  whileAnswering = async () => {
    await send('Which shed do I paint first?');
    const second = await send('The green shed, I mean.');
    whileAnswering = () => during(second);
  };
  await send('Good morning, what is on today?');
  await quiet();
};

describe.each([['that came before the first model call', cameBeforeTheCall, 0], ['that waited with it', waitedTogether, 1]] as const)('a second message %s', (_when, play, before) => {
  it('cannot be taken back, the page is told, and it is answered once', async () => {
    let press: { status: number; error?: string } | undefined, told = false;
    await play(async (second) => { told = toldThePage(second); press = await takeBack(second); });
    expect(press).toEqual({ status: 409, error: 'The agent has already started on this message, so it can no longer be taken back.' });
    expect(told).toBe(true);
    expect(calls).toHaveLength(before + 1);
    expect(calls[before]).toContain('The green shed, I mean.');
    expect(said()).toHaveLength(before + 1);
    expect(requests()).toEqual(Array(before + 2).fill('done'));
  });

  it('ends with the first on Stop, and no turn follows', async () => {
    let words = '';
    await play(async () => { words = await stop(); });
    expect(words).toBe('Stopped. 2 requests ended.');
    expect(requests().slice(before)).toEqual(['abandoned', 'abandoned']);
    expect(turns()).toHaveLength(before + 1);
    expect(calls).toHaveLength(before + 1);
    expect(nextOwed(box.MAIN)).toEqual([]);
  });
});

describe('a message that comes after the first model call has begun', () => {
  it('can still be taken back, and then gets no turn', async () => {
    let press: { status: number } | undefined, late = '';
    whileAnswering = async () => { late = await send('And the fence too.'); press = await takeBack(late); };
    await send('Which shed do I paint first?');
    await quiet();
    expect(press?.status).toBe(200);
    expect(toldThePage(late)).toBe(false);
    expect(requests()).toEqual(['done', 'abandoned']);
    expect(turns()).toHaveLength(1);
  });

  it('is not ended by a Stop of that turn, and gets its own', async () => {
    whileAnswering = async () => { await send('And the fence too.'); await stop(); };
    await send('Which shed do I paint first?');
    await vi.waitFor(() => expect(requests()).toEqual(['abandoned', 'done']), { timeout: 20_000, interval: 100 });
    expect(turns()).toEqual(['Which shed do I paint first?', 'And the fence too.']);
  }, 30_000);
});

it('a second message still not taken up when Stop is pressed is left to its own turn', async () => {
  let second = '';
  whileJudging = async () => { second = await send('The green shed, I mean.'); await stop(); await wait(50); frames.length = 0; };
  await send('Which shed do I paint first?');
  await vi.waitFor(() => expect(turns()).toHaveLength(2), { timeout: 20_000, interval: 5 });
  await vi.waitFor(() => expect(requests()).toEqual(['abandoned', 'done']), { timeout: 20_000, interval: 100 });
  expect(frames.filter((f) => f.type === 'chat:taken_up')).toEqual([expect.objectContaining({ messageIds: [second] })]);
  expect(turns()).toEqual(['Which shed do I paint first?', 'The green shed, I mean.']);
}, 45_000);

it('a job the engine parks while two messages are taken up belongs to the first', async () => {
  whileJudging = async () => { await send('The green shed, I mean.'); };
  whileAnswering = async () => { parkJob(box.MAIN, 'the rest comes later', Date.now() + 3_600_000); };
  await send('Please plan the painting of the shed.');
  await quiet();
  expect(all("SELECT m.content FROM work t LEFT JOIN messages m ON m.id = t.source_message_id WHERE t.kind = 'task' AND t.next_attempt_at IS NOT NULL"))
    .toEqual(['Please plan the painting of the shed.']);
});
