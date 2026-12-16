// When the agent's last finished reply was written by another model, the turn's first call carries one line
// that says so, right after the conversation; a later call of the turn neither repeats it nor calls it stale.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', () => ({
  getDb: () => {
    if (!mockDb.current) throw new Error('test DB not initialized');
    return mockDb.current;
  },
  getDbPath: () => ':memory:',
}));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => undefined }));
vi.mock('../../../receipt.js', () => ({ writeContextReceipt: () => undefined }));
vi.mock('../../../../runtime.js', () => ({ enforceModelCapabilities: async () => undefined }));

import { runMigrations } from '../../../../../db/migrations.js';
import { recordCost } from '../../../../../costs/tracker.js';
import { invalidateDailySpendCache } from '../../../../../costs/spend.js';
import { advance, initState, type AgentTurnState } from '../../../state.js';
import { injectAndRecord, type PreCallInjectionInputs } from '../pre-call-injections.js';

const AGENT = 'worker-1';
const CALL_MODEL = 'test-model';
const NOTE = 'model changed';

function inputsFor(): PreCallInjectionInputs {
  return {
    agentId: AGENT, turnNumber: 3, modelId: CALL_MODEL,
    messages: [{ role: 'user', content: 'What did you say last time?' }] as unknown as PreCallInjectionInputs['messages'],
    systemPrompt: 'you are worker-1',
    ctx: {} as PreCallInjectionInputs['ctx'],
    mctx: {} as PreCallInjectionInputs['mctx'],
    volatileFrom: 1,
    counterparty: { kind: 'engine', name: 'engine' } as unknown as PreCallInjectionInputs['counterparty'],
    steerAwaitingConfirm: null,
    turnCtx: { agentId: AGENT, conversationId: null, root: null } as unknown as PreCallInjectionInputs['turnCtx'],
    db: mockDb.current as unknown as PreCallInjectionInputs['db'],
  };
}
const freshState = (): AgentTurnState => advance(initState({ agentId: AGENT } as Parameters<typeof initState>[0]), { loopCount: 1 });
const reply = (modelId: string, finished = true): void => recordCost({
  agentId: AGENT, modelId, providerId: 'p', inputTokens: 1, outputTokens: 1,
  requestType: 'agent_turn', callPurpose: 'agent_turn', ...(finished ? { latencyMs: 10 } : {}),
});
const text = (m: { content: unknown }): string => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
const notes = (msgs: Array<{ content: unknown }>): string[] => msgs.map(text).filter((t) => t.includes(NOTE));

function seedModel(id: string, name: string, providerType = 'openai-compatible'): void {
  const d = mockDb.current!;
  d.prepare(`INSERT OR IGNORE INTO providers (id, name, type, base_url, auth_type, behaves_like, is_validated, created_at, updated_at)
    VALUES (?, ?, ?, 'http://localhost/v1', 'none', NULL, 1, datetime('now'), datetime('now'))`).run(`p-${providerType}`, providerType, providerType);
  d.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, context_window, max_output_tokens, thinking_enabled, is_enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, '["text","tools","thinking"]', 65536, 4096, 1, 1, datetime('now'), datetime('now'))`).run(id, `p-${providerType}`, name, id);
}

/** The day's limit and what this agent's ledger has already spent against it. */
function setDailyBudget(limitUsd: number, spentUsd: number): void {
  mockDb.current!.prepare(`UPDATE budgets SET limit_usd = ? WHERE id = 'global_daily'`).run(limitUsd);
  if (spentUsd > 0) {
    recordCost({ agentId: AGENT, modelId: CALL_MODEL, providerId: 'p-openai', inputTokens: 0, outputTokens: 0, costUsd: spentUsd });
  }
}

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Worker', 'idle', '1970-01-01')`).run(AGENT);
  invalidateDailySpendCache();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('the agent is told when its model changed', () => {
  it('a last reply on another model puts one line after the conversation, before every other injection', async () => {
    reply('model-a');
    const input = inputsFor();
    const { messages } = await injectAndRecord(freshState(), { ...input, modelId: 'model-b' });
    expect(notes(messages)).toHaveLength(1);
    expect(text(messages[1])).toContain('your model changed from model-a to model-b');
  });

  it("the turn's second call holds the line once and no notice that it no longer applies", async () => {
    reply('model-a');
    seedModel(CALL_MODEL, CALL_MODEL);
    const first = inputsFor();
    const r1 = await injectAndRecord(freshState(), first);
    expect(notes(r1.messages)).toHaveLength(1);
    const second = { ...first, messages: inputsFor().messages, mctx: {} as PreCallInjectionInputs['mctx'] };
    const r2 = await injectAndRecord(advance(r1.state, { loopCount: 2 }), second);
    expect(notes(r2.messages)).toHaveLength(1);
    expect(r2.messages.map(text).some((t) => t.includes('no longer applies') && t.includes(NOTE))).toBe(false);
  });

  it('the same model in the ledger and in the call: no line', async () => {
    reply(CALL_MODEL);
    expect(notes((await injectAndRecord(freshState(), inputsFor())).messages)).toHaveLength(0);
  });

  it('no ledger row at all: no line', async () => {
    expect(notes((await injectAndRecord(freshState(), inputsFor())).messages)).toHaveLength(0);
  });

  it('a newer cut call on another model is not a reply: no line', async () => {
    reply(CALL_MODEL);
    reply('model-c', false);
    expect(notes((await injectAndRecord(freshState(), inputsFor())).messages)).toHaveLength(0);
  });

  it('a known model is named by its name', async () => {
    seedModel('model-a', 'Model A');
    reply('model-a');
    const [line] = notes((await injectAndRecord(freshState(), inputsFor())).messages);
    expect(line).toContain('from Model A');
  });

  it('the spent day sends this paid call to a free model: no line', async () => {
    seedModel(CALL_MODEL, CALL_MODEL);
    seedModel('m-free', 'Free Local', 'ollama');
    setDailyBudget(25, 30);
    reply('m-free');
    expect(notes((await injectAndRecord(freshState(), inputsFor())).messages)).toHaveLength(0);
  });

  it('the same set-up with the day unspent still gets the line', async () => {
    seedModel(CALL_MODEL, CALL_MODEL);
    seedModel('m-free', 'Free Local', 'ollama');
    setDailyBudget(25, 0);
    reply('m-free');
    const [line] = notes((await injectAndRecord(freshState(), inputsFor())).messages);
    expect(line).toContain('your model changed from Free Local');
  });
});
