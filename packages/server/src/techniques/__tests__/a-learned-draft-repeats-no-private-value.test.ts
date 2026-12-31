// A learned draft that repeats a private value of the work it was made from goes back to the Trainer with that value named.
// The nightly pass, the message to the Trainer and its turn are the real ones; only the model is a script.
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
vi.mock('../../memory/vector-search.js', async (orig) => ({ ...(await orig<object>()), vectorSearch: async () => [] }));

const { scratchDojo, MAIN, OPEN_SCOPE } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('private-values');
const { getDb } = await import('../../db/connection.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { getTechniqueDetail } = await import('../store.js');
const { runDistillationCycle } = await import('../distillation.js');
const { tookSteps } = await import('./the-steps-of-a-finished-task.js');
type Step = import('./the-steps-of-a-finished-task.js').Step;

const TRAINER = model.trainer;
const STEPS: Step[] = [
  ['file_read', { text: 'From: Mara Ellery <mara.ellery@example.com>. I have moved to 3 Orchard Row. My account is 5520-1184-07.' }],
  ['file_write', { text: 'Changed the card and 2 open orders. The card and 2 open orders show 3 Orchard Row; open orders keep a copy.' }],
];
let round = 0;

beforeAll(() => {
  const db = getDb();
  db.prepare("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'anthropic', 'api_key')").run();
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, is_enabled) VALUES ('m', 'p', 'M', 'm-1', '[\"tools\"]', 200000, 1)").run();
  db.prepare("INSERT INTO agents (id, name, model_id, status, config, classification, spawn_depth, created_by, permissions) VALUES (?, 'trainer', 'm', 'idle', '{}', 'sensei', 1, ?, ?)").run(TRAINER, MAIN, JSON.stringify(OPEN_SCOPE));
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('trainer_agent_id', ?), ('setup_completed', 'true')").run(TRAINER);
  clearPlatformConfigCache();
});
beforeEach(() => { model.script.length = 0; round += 1; });

/** Three finished address changes, the nightly pass over them, and the Trainer's turn with these saves; what each save was told. */
async function nightWith(...drafts: string[]): Promise<string[]> {
  const db = getDb(), at = Date.now(), title = `Change a customer address ${'abc'[round - 1].repeat(4)}`;
  for (let i = 0; i < 3; i++) {
    const id = `t${round}-${i}`;
    db.prepare("INSERT INTO deliveries (id, agent_id, tool, channel, outcome) VALUES (?, ?, 'send_message', 'chat', 'delivered')").run(`del-${id}`, MAIN);
    db.prepare(`INSERT INTO work (id, kind, agent_id, requester, root_kind, root_id, state, intent, wakes, closes_thread, title, opened_at, updated_at, closed_at, result_delivery_id)
       VALUES (?, 'task', ?, 'schedule', 'legacy', 'legacy', 'done', 'FYI', 0, 0, ?, ?, ?, ?, ?)`).run(id, MAIN, title, at, at, at, `del-${id}`);
    tookSteps(db, id, MAIN, STEPS);
  }
  model.script.push(...drafts.map((example, i) => [{ id: `save-${round}-${i}`, name: 'save_technique', arguments: {
    name: `change-address-${round}`, display_name: `Change an address ${round}`, description: 'Changes an address everywhere it stands.',
    instructions: `# Change an address\n\n1. Look the customer up by account number.\n2. Change the card and the open orders.\n\n## Example\n${example}`, publish: false } }]));
  await runDistillationCycle();
  const told = () => db.prepare("SELECT content FROM messages WHERE agent_id = ? AND role = 'tool' AND content LIKE ? ORDER BY seq").pluck().all(TRAINER, `%save-${round}-%`) as string[];
  await vi.waitFor(() => expect(told()).toHaveLength(drafts.length), { timeout: 20_000, interval: 50 });
  await vi.waitFor(() => expect(db.prepare('SELECT status FROM agents WHERE id = ?').pluck().get(TRAINER)).toBe('idle'), { timeout: 20_000, interval: 50 });
  return told();
}
const saved = () => getTechniqueDetail(`change-address-${round}`)?.instructions ?? null;

it('an account number, its last four digits or a mail address goes back every time, and the draft without it is saved', async () => {
  const told = await nightWith('Account 5520 1184 07 moves.', 'The account ending 8407 moves.', 'Write to mara.ellery@example.com.', 'In 2026, account AC-1 and its 2 open orders move.');
  expect(told[0]).toContain('5520 1184 07');
  expect(told[1]).toContain('8407');
  expect(told[2]).toContain('mara.ellery@example.com');
  expect(told[3]).toContain('saved successfully');
  expect(saved()).toContain('account AC-1');
});

it('a name from the records goes back in small letters or as a surname, and a street without its number; one the draft keeps is saved', async () => {
  const told = await nightWith('the card of mara ellery moves', 'She now lives in orchard row.', 'The card of Ellery moves.');
  expect(told[0]).toContain('Mara Ellery');
  expect(told[1]).toContain('Orchard Row');
  expect(told[2]).toContain('saved successfully');
});

it('capital letters alone make nothing private', async () => {
  const told = await nightWith('Open the list in Google Sheets for Jane Doe.');
  expect(told[0]).toContain('saved successfully');
});
