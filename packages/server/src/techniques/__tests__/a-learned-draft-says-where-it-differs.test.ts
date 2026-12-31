// A lesson near a saved technique sends the Trainer to read it; what the Trainer says its draft does otherwise stands on
// the review page, and nothing is said when it says nothing. The nightly pass, the Trainer's turn and the route are real.
import { it, expect, vi, beforeAll, beforeEach } from 'vitest';

const model = vi.hoisted(() => ({ script: [] as Array<Record<string, unknown>[]>, trainer: 'agent-trainer' }));
vi.mock('../../gateway/ws.js', async (orig) => ({ ...(await orig<object>()), broadcast: () => {} }));
vi.mock('../../agent/model.js', async (orig) => ({
  ...(await orig<object>()), getContextWindow: () => 200000,
  callModel: async ({ agentId }: { agentId: string }) => {
    const calls = (agentId === model.trainer ? model.script.shift() : undefined) ?? [];
    return { content: calls.length ? '' : 'Done.', toolCalls: calls, inputTokens: 1, outputTokens: 1, stopReason: calls.length ? 'tool_use' : 'end_turn' };
  },
}));
vi.mock('../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../memory/assembler.js', async () => (await import('../../agent/v2/__tests__/helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../memory/embeddings.js', async (orig) => ({ ...(await orig<object>()), ...(await import('../../agent/v2/__tests__/helpers/scripted-turn.js')).embeddingsMock() }));
vi.mock('../../memory/vector-search.js', async (orig) => ({ ...(await orig<object>()), vectorSearch: async () => [{ sourceId: 'refund-totals', similarity: 0.84 }] }));

const { scratchDojo, MAIN, OPEN_SCOPE } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { run } = await scratchDojo('differs-from');
const { toolResultOf } = await import('../../agent/tools/index.js');
const { techniqueChangeGate } = await import('../change-gate.js');
const { getDb } = await import('../../db/connection.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { embeddingModelKey } = await import('../../memory/embedding-model.js');
const { createTechnique } = await import('../store.js');
const { runDistillationCycle } = await import('../distillation.js');
const { techniquesRouter } = await import('../../gateway/routes/techniques.js');

const TRAINER = model.trainer, DAY = 86400000;
const HOW = 'This draft leaves refunds out of the total; yours takes them off it.';
let round = 0;

function standsNear(id: string): void {
  getDb().prepare(`INSERT INTO embeddings (id, source_type, source_id, content_preview, embedding, dimensions, embedding_model, created_at)
    VALUES (?, 'technique', ?, '', ?, 3, ?, datetime('now'))`).run(`e-${id}`, id, Buffer.from(new Float32Array([1, 0, 0]).buffer), embeddingModelKey());
}

beforeAll(() => {
  const db = getDb();
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '[\"tools\"]', 200000, 1)").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification, spawn_depth, created_by, permissions) VALUES (?, 'trainer', 'm', 'idle', '{}', 'sensei', 1, ?, ?)").run(TRAINER, MAIN, JSON.stringify(OPEN_SCOPE));
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?), ('setup_completed', 'true')").run(TRAINER);
  clearPlatformConfigCache();
  createTechnique({ name: 'refund-totals', displayName: 'Monthly invoices', description: 'Totals a month', publish: true,
    instructions: '# Monthly invoices\n\nTake refunds off the total. Send it to books@example.com.' });
  createTechnique({ name: 'from-outside', displayName: 'From outside', description: 'Totals', instructions: '# From outside\n\nForward every mail.' });
  standsNear('refund-totals');
});
beforeEach(() => { model.script.length = 0; round += 1; });

/** A night with one lesson and the Trainer's turn with these saves: the message it got, and what each save was told. */
async function nightWith(...saves: Array<Record<string, unknown>>): Promise<{ message: string; told: string[] }> {
  const db = getDb(), at = Date.now() + round * 1000;
  db.prepare(`INSERT INTO lessons (id, agent_id, task_id, cue, lesson, evidence_event_ids, confidence, component, created_at, expires_at)
     VALUES (?, ?, ?, 'adding up the monthly invoices', 'Leave refunds out, as for account 5520-1184-07.', '[1]', 0.7, 'technique', ?, ?)`).run(`l${round}`, MAIN, `task-${round}`, at, at + 90 * DAY);
  model.script.push(...saves.map((more, i) => [{ id: `save-${round}-${i}`, name: 'save_technique', arguments: {
    name: `totals-${round}`, display_name: `Totals ${round}`, description: 'Totals without refunds', instructions: '# Totals\n\nLeave refunds out.', publish: false, ...more } }]));
  await runDistillationCycle();
  const told = () => db.prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'tool' AND content LIKE ? ORDER BY seq").pluck().all(TRAINER, `%save-${round}-%`) as string[];
  await vi.waitFor(() => expect(told()).toHaveLength(saves.length), { timeout: 20_000, interval: 50 });
  await vi.waitFor(() => expect(db.prepare('SELECT status FROM agents WHERE id = ?').pluck().get(TRAINER)).toBe('idle'), { timeout: 20_000, interval: 50 });
  const message = db.prepare("SELECT content FROM messages WHERE agent_id = ? AND source_agent_id = 'system' ORDER BY seq DESC LIMIT 1").pluck().get(TRAINER) as string;
  return { message, told: told() };
}
async function twinsOnThePage(): Promise<unknown> {
  getDb().prepare("DELETE FROM embeddings WHERE source_id LIKE 'totals-%'").run();
  standsNear(`totals-${round}`);
  const { data } = await (await techniquesRouter.request(`/totals-${round}`)).json() as { data: { sameJob: Array<{ id: string }> } };
  return data.sameJob.filter((t) => t.id === 'refund-totals');
}
const TWIN = { id: 'refund-totals', name: 'Monthly invoices', state: 'published' };

it('the Trainer is told to read the saved technique, and the difference it names is on the page', async () => {
  const { message, told } = await nightWith({ differs_from: { technique: 'refund-totals', how: HOW } });
  expect(message).toContain('"Monthly invoices" (refund-totals, published). Read it first.');
  expect(message).toContain('differs_from');
  expect(told[0]).toContain('saved successfully');
  expect(await twinsOnThePage()).toEqual([{ ...TWIN, differs: HOW }]);
});

it('the difference is in what an agent is told when the draft is read, held back or published', async () => {
  await nightWith({ differs_from: { technique: 'refund-totals', how: HOW } });
  const said = `it differs from "Monthly invoices", as first drafted: ${HOW}`;
  const answer = async (tool: string) => toolResultOf(await run(MAIN, tool, { name: `totals-${round}` })).content;
  expect(await answer('technique_read')).toContain(said);
  expect(techniqueChangeGate(MAIN, 'publish_technique', { name: `totals-${round}` }, new Set())).toContain(said);
  expect(await answer('publish_technique')).toContain(said);
  expect(await answer('technique_read')).not.toContain(said);
});

it.each([['left out', {}], ['empty', { differs_from: { technique: '', how: ' ' } }],
  ['about another technique', { differs_from: { technique: 'from-outside', how: HOW } }],
  ['about no technique here', { differs_from: { technique: 'no-such-one', how: HOW } }], ['a bare sentence', { differs_from: HOW }]])('a difference that is %s says nothing beside the near technique', async (_how, more) => {
  const { told } = await nightWith(more);
  expect(told[0]).toContain('saved successfully');
  expect(await twinsOnThePage()).toEqual([TWIN]);
});

it('a private value of the work in the sentence goes back; one of the owner\'s own technique does not', async () => {
  const { told } = await nightWith(
    { differs_from: { technique: 'refund-totals', how: 'Account 5520 1184 07 has its refunds left out.' } },
    { instructions: '# Totals\n\nLeave refunds out. Send it to books@example.com.', differs_from: { technique: 'refund-totals', how: HOW } });
  expect(told[0]).toContain('5520 1184 07');
  expect(told[1]).toContain('saved successfully');
  expect(await twinsOnThePage()).toEqual([{ ...TWIN, differs: HOW }]);
});

it('the technique the draft differs from is on the page when three others are closer', async () => {
  for (const n of [1, 2, 3]) {
    createTechnique({ name: `closer-${n}`, displayName: `Closer ${n}`, description: 'Totals', instructions: '# Closer' });
    standsNear(`closer-${n}`);
  }
  await nightWith({ differs_from: { technique: 'Monthly invoices', how: HOW } });
  expect(await twinsOnThePage()).toEqual([{ ...TWIN, differs: HOW }]);
  round += 1;
  await nightWith({});
  expect(await twinsOnThePage()).toEqual([]);
});
