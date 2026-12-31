// The steps the engine shows for a request are in every model call of the turn: once, directly behind the ask, the
// same bytes. The driver's two steps, the real injector, assembler and store; scripted: the match score, the provider.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
type Wire = Array<{ role: string; content: unknown }>;
const dialled = vi.hoisted(() => ({ sent: [] as unknown[], failNext: null as Error | null }));
vi.mock('../../../../model.js', async (original) => ({
  ...(await original<typeof import('../../../../model.js')>()),
  callModel: async (p: { messages: unknown[] }) => {
    dialled.sent.push([...p.messages]);
    const fail = dialled.failNext;
    dialled.failNext = null;
    if (fail) throw fail;
    return { content: 'Working on it.', toolCalls: [], inputTokens: 10, outputTokens: 4, stopReason: 'end_turn' };
  },
}));
vi.mock('../../../classifiers/technique.js', async (original) => ({
  ...(await original<typeof import('../../../classifiers/technique.js')>()),
  semanticTechniqueMatches: async (_q: string, techniques: Array<{ id: string }>) => techniques.map((technique) => ({ technique, score: 0.95 })),
}));
vi.mock('../../../../../memory/embeddings.js', () => ({
  generateEmbedding: async () => null, queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
}));
vi.mock('../../../../runtime.js', () => ({}));

import { runMigrations } from '../../../../../db/migrations.js';
import { insertMessage } from '../../../../../memory/message-store.js';
import { AgentError } from '../../../../errors.js';
import { STREAM_IDLE_TIMEOUT_CODE } from '../../../../stream-patience.js';
import { endTurnContext, openTurnContext, type TurnContext } from '../../../../turn-context.js';
import { advance } from '../../../state.js';
import { turnState } from '../../../__tests__/helpers/turn-state.js';
import { runCallLLM, CALL_LLM_PHASE } from '../../call-llm/index.js';
import { runAssemble, ASSEMBLE_PHASE, type AssembleContext } from '../index.js';

const AGENT = 'helper', BIG = 'm-big', SMALL = 'm-small', TURN = 5, SMALL_ROOM = 28_000, ASK = 'Reconcile the bay ledger, please.';
const OWNER = { kind: 'user' as const, name: 'the owner', relation: 'owner' as const, channel: 'dashboard' as const, senderId: null, threadId: null, senderIsAgent: false };
let dir = '', turnCtx: TurnContext;
const db = () => mockDb.current!;

beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  dialled.sent.length = 0; dialled.failNext = null;
  db().prepare("INSERT INTO providers (id,name,type,auth_type,is_validated) VALUES ('p','P','anthropic','agent-sdk',1)").run();
  const model = db().prepare(`INSERT INTO models (id,provider_id,name,api_model_id,capabilities,context_window,max_output_tokens,is_enabled) VALUES (?,'p',?,?,'["text","tools"]',?,4096,1)`);
  model.run(BIG, 'Big', 'big', 200_000); model.run(SMALL, 'Small', 'small', 64_000);
  db().prepare("INSERT INTO agents (id,name,model_id,status,config) VALUES (?,'Helper',?,'idle','{}')").run(AGENT, BIG);
  dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'steps-stay-'));
  fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), '# Ledger\nCompare each bay total with the manifest.\n');
  db().prepare("INSERT INTO techniques (id,name,description,state,directory_path,enabled) VALUES ('ledger','Ledger','Reconciles','published',?,1)").run(dir);
  turnCtx = Object.assign(openTurnContext(AGENT), { turnNumber: TURN, inboundClassifiedAsWork: false, conversationId: null });
});
afterEach(() => { endTurnContext(AGENT); db().close(); fs.rmSync(dir, { recursive: true, force: true }); });

/** One iteration of the driver, built for `modelId` and dialled on `pick`. */
async function call(loopCount: number, modelId = BIG, pick = modelId, asked = loopCount > 1): Promise<void> {
  if (!asked) insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: ASK, turnNumber: TURN });
  const window = modelId === BIG ? 200_000 : 64_000;
  const state = advance(turnState(AGENT, modelId, { turnNumber: TURN, contextWindow: window }), { phase: ASSEMBLE_PHASE, loopCount });
  const out = await runAssemble(state, {
    agentId: AGENT, turnCtx, turnNumber: TURN, db: db(), contextModelId: modelId, contextWindow: window,
    counterparty: OWNER, chosenConvKey: null, hasUnansweredUser: true, isA2ATurn: false, isEngineTurn: false, isNotificationTurn: false,
    lastUserMessageContent: ASK, latestTtsEngine: null, latestUserSource: null, mostRecentIsA2A: false, pendingEngineEvent: null,
    mostRecentInbound: null, waitingConvs: [], engineStartAckDeliveredThisTurn: false, startAckRepliedNow: () => false,
    isAutoRouted: false, revertTriggerStampOnAbort: () => undefined,
  } as AssembleContext);
  if (out.directive !== 'proceed') throw new Error(out.reason);
  const called = await runCallLLM(advance(out.state, { phase: CALL_LLM_PHASE }), {
    ...out, selection: { ...out.selection, modelId: pick }, agentId: AGENT, turnCtx, turnNumber: TURN, counterparty: OWNER, isA2ATurn: false, isAutoRouted: false,
    revertTriggerStampOnAbort: () => undefined,
  } as never);
  expect(called.directive).toBe('proceed');
}
/** The tool round the model asked for on call `n`. */
function round(n: number, result = 'read'): void {
  insertMessage({ agentId: AGENT, role: 'assistant', turnNumber: TURN, content: JSON.stringify([{ type: 'tool_use', id: `c${n}`, name: 'file_read', input: { path: `/bay-${n}.txt` } }]) });
  insertMessage({ agentId: AGENT, role: 'tool', turnNumber: TURN, content: JSON.stringify([{ type: 'tool_result', tool_use_id: `c${n}`, content: result }]) });
}
const text = (m: unknown) => JSON.stringify(m);
/** The message holding the steps in the last array sent, which must be there once and directly behind the ask. */
function stepsBehindTheAsk(): string {
  const wire = dialled.sent.at(-1) as Wire;
  const at = wire.flatMap((m, i) => (text(m).includes('Compare each bay total') ? [i] : []));
  expect(at, 'the steps, once').toHaveLength(1);
  expect(text(wire[at[0] - 1]), 'directly behind the ask').toContain(ASK);
  return text(wire[at[0]]);
}

describe('the steps shown for a request', () => {
  it('are in calls 1, 2 and 3 once, behind the ask, with the same bytes and one use counted', async () => {
    await call(1); const first = stepsBehindTheAsk();
    round(1); await call(2); expect(stepsBehindTheAsk()).toBe(first);
    round(2); await call(3); expect(stepsBehindTheAsk()).toBe(first);
    const [one, two, three] = dialled.sent as Wire[];
    expect(two.slice(0, one.length).map(text), 'call 2 begins with call 1').toEqual(one.map(text));
    expect(three.slice(0, two.length).map(text), 'call 3 begins with call 2').toEqual(two.map(text));
    expect(db().prepare("SELECT usage_count FROM techniques WHERE id='ledger'").pluck().get()).toBe(1);
  });

  it('are in a later call that is sent anew after a failure, and in the call after it', async () => {
    await call(1); const first = stepsBehindTheAsk();
    round(1); dialled.failNext = new AgentError('stalled', AGENT, { code: STREAM_IDLE_TIMEOUT_CODE, retryable: true });
    await call(2);
    expect(dialled.sent).toHaveLength(3);
    expect(stepsBehindTheAsk()).toBe(first);
    round(2); await call(3); expect(stepsBehindTheAsk()).toBe(first);
  });

  it('go along when another model takes the turn over', async () => {
    await call(1); const first = stepsBehindTheAsk();
    round(1); await call(2, SMALL);
    expect(stepsBehindTheAsk()).toBe(first);
  });

  it.each([1, 2])('are there once when call %i is built again for a smaller model', async (rebuilt) => {
    db().prepare('UPDATE models SET context_window = ? WHERE id = ?').run(SMALL_ROOM, SMALL);
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: 'What is in bay 1?', turnNumber: 1 });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: 'Crate, bay, weight, seal number. '.repeat(1800), turnNumber: 1 });
    for (let n = 1; n <= rebuilt; n++) {
      if (n > 1) round(n);
      await call(n, BIG, n === rebuilt ? SMALL : BIG);
      stepsBehindTheAsk();
    }
    expect(text(dialled.sent.at(-1)).length, 'the premise: it was built again without the long answer').toBeLessThan(30_000);
  });

  it('are behind the ask when a new session starts with it', async () => {
    db().prepare("UPDATE agents SET session_started_at = datetime('now', '-1 hour')").run();
    await call(1); const first = stepsBehindTheAsk();
    expect(text(dialled.sent[0])).toContain('[New Session]');
    round(1); await call(2); expect(stepsBehindTheAsk()).toBe(first);
  });

  it('are behind the ask when an earlier answer was written after it arrived', async () => {
    insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: ASK, turnNumber: TURN });
    insertMessage({ agentId: AGENT, role: 'assistant', lane: 'owner', content: 'The gate is shut.', turnNumber: TURN - 1 });
    await call(1, BIG, BIG, true);
    round(1); await call(2); stepsBehindTheAsk();
  });

  it('become one line that says how to load them when the room is gone', async () => {
    fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), `Compare each bay total\n${'Check the seal. '.repeat(1500)}`);
    await call(1); stepsBehindTheAsk();
    db().prepare('UPDATE models SET context_window = ? WHERE id = ?').run(SMALL_ROOM, SMALL);
    round(1); await call(2, SMALL);
    const wire = text(dialled.sent.at(-1));
    expect(wire).not.toContain('Compare each bay total');
    expect(wire).toContain('technique_read(name=\\"ledger\\") opens them');
  });
});
