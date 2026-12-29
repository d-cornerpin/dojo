// When the owner's technique and one the Dojo learned both fit a request, the owner's is shown first. A learned one
// says so and stands below the owner's words; apart from that its steps are shown like any other. Read off the request
// that is sent: the driver's two steps, the real matcher, assembler and store; scripted: the search scores, the provider.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../../../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:', closeDb: vi.fn() }));
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));
type Sent = { messages: Array<{ role: string; content: unknown }>; systemPrompt: string };
const dialled = vi.hoisted(() => ({ sent: [] as unknown[], failNext: null as Error | null }));
vi.mock('../../../../model.js', async (original) => ({
  ...(await original<typeof import('../../../../model.js')>()),
  callModel: async (p: { messages: unknown[]; systemPrompt: string }) => {
    dialled.sent.push({ messages: [...p.messages], systemPrompt: p.systemPrompt });
    const fail = dialled.failNext;
    dialled.failNext = null;
    if (fail) throw fail;
    return { content: 'Working on it.', toolCalls: [], inputTokens: 10, outputTokens: 4, stopReason: 'end_turn' };
  },
}));
const search = vi.hoisted(() => ({ hits: [] as Array<{ sourceId: string; similarity: number }> }));
vi.mock('../../../../../memory/vector-search.js', async (original) => ({
  ...(await original<typeof import('../../../../../memory/vector-search.js')>()),
  vectorSearch: async (_q: string, _a?: string, o?: { sourceType?: string }) => (o?.sourceType === 'technique' ? search.hits : []),
}));
vi.mock('../../../../../memory/embeddings.js', () => ({
  generateEmbedding: async () => null, queueEmbedding: () => undefined, storeEmbedding: async () => undefined, refreshEmbedding: () => undefined,
}));
vi.mock('../../../../runtime.js', () => ({}));

import { runMigrations } from '../../../../../db/migrations.js';
import { insertMessage } from '../../../../../memory/message-store.js';
import { userProfilePath } from '../../../../../prompt/user-profile.js';
import { AgentError } from '../../../../errors.js';
import { STREAM_IDLE_TIMEOUT_CODE } from '../../../../stream-patience.js';
import { endTurnContext, openTurnContext, type TurnContext } from '../../../../turn-context.js';
import { advance } from '../../../state.js';
import { turnState } from '../../../__tests__/helpers/turn-state.js';
import { runCallLLM, CALL_LLM_PHASE } from '../../call-llm/index.js';
import { runAssemble, ASSEMBLE_PHASE, type AssembleContext } from '../index.js';

const AGENT = 'helper', MODEL = 'm-big', TURN = 5, ASK = "Total this month's invoices, please.";
const LEARNED = / The Dojo learned this technique from past work\. It yields to .+'s words, standing rules \(USER\.md and the vault\) and own techniques: where they differ, those come first\./;
const OWNER = { kind: 'user' as const, name: 'the owner', relation: 'owner' as const, channel: 'dashboard' as const, senderId: null, threadId: null, senderIsAgent: false };
let root = '', turnCtx: TurnContext;
const db = () => mockDb.current!;

function technique(id: string, name: string, md: string, learnedFrom: string | null): void {
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'TECHNIQUE.md'), md);
  db().prepare("INSERT INTO techniques (id,name,description,state,directory_path,enabled,learned_from) VALUES (?,?,'Totals','published',?,1,?)").run(id, name, dir, learnedFrom);
}

beforeEach(() => {
  mockDb.current = new Database(':memory:'); runMigrations();
  dialled.sent.length = 0; dialled.failNext = null; search.hits = [];
  db().prepare("INSERT INTO providers (id,name,type,auth_type,is_validated) VALUES ('p','P','anthropic','agent-sdk',1)").run();
  db().prepare(`INSERT INTO models (id,provider_id,name,api_model_id,capabilities,context_window,max_output_tokens,is_enabled) VALUES (?,'p','Big','big','["text","tools"]',200000,4096,1)`).run(MODEL);
  db().prepare(`INSERT INTO agents (id,name,model_id,status,config) VALUES (?,'Helper',?,'idle','{"shareUserProfile":true}')`).run(AGENT, MODEL);
  root = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'owner-first-'));
  technique('owners', 'Monthly invoices', '# Invoices\nInclude refunds.\n', null);
  technique('learned', 'Invoice totals', '# Totals\nLeave refunds out.\n', 'batch-1');
  turnCtx = Object.assign(openTurnContext(AGENT), { turnNumber: TURN, inboundClassifiedAsWork: false, conversationId: null });
});
afterEach(() => { endTurnContext(AGENT); db().close(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(userProfilePath(), { force: true }); });

/** One iteration of the driver; the request it sent. */
async function call(loopCount = 1): Promise<Sent> {
  if (loopCount === 1) insertMessage({ agentId: AGENT, role: 'user', lane: 'owner', senderId: 'owner', content: ASK, turnNumber: TURN });
  else {
    insertMessage({ agentId: AGENT, role: 'assistant', turnNumber: TURN, content: JSON.stringify([{ type: 'tool_use', id: `c${loopCount}`, name: 'file_read', input: { path: `/${loopCount}.txt` } }]) });
    insertMessage({ agentId: AGENT, role: 'tool', turnNumber: TURN, content: JSON.stringify([{ type: 'tool_result', tool_use_id: `c${loopCount}`, content: 'read' }]) });
  }
  const state = advance(turnState(AGENT, MODEL, { turnNumber: TURN, contextWindow: 200_000 }), { phase: ASSEMBLE_PHASE, loopCount });
  const out = await runAssemble(state, {
    agentId: AGENT, turnCtx, turnNumber: TURN, db: db(), contextModelId: MODEL, contextWindow: 200_000,
    counterparty: OWNER, chosenConvKey: null, hasUnansweredUser: true, isA2ATurn: false, isEngineTurn: false, isNotificationTurn: false,
    lastUserMessageContent: ASK, latestTtsEngine: null, latestUserSource: null, mostRecentIsA2A: false, pendingEngineEvent: null,
    mostRecentInbound: null, waitingConvs: [], engineStartAckDeliveredThisTurn: false, startAckRepliedNow: () => false,
    isAutoRouted: false, revertTriggerStampOnAbort: () => undefined,
  } as AssembleContext);
  if (out.directive !== 'proceed') throw new Error(out.reason);
  await runCallLLM(advance(out.state, { phase: CALL_LLM_PHASE }), {
    ...out, selection: { ...out.selection, modelId: MODEL }, agentId: AGENT, turnCtx, turnNumber: TURN, counterparty: OWNER, isA2ATurn: false, isAutoRouted: false,
    revertTriggerStampOnAbort: () => undefined,
  } as never);
  return dialled.sent.at(-1) as Sent;
}
const said = (sent: Sent): string[] => sent.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)));
const stepsOf = (sent: Sent): string => {
  const holding = said(sent).filter((m) => m.includes('--- TECHNIQUE:'));
  expect(holding, 'one technique in full').toHaveLength(1);
  return holding[0];
};

describe("the owner's technique and a learned one", () => {
  it("both fit strongly: the owner's steps are shown, however the scores fall, and the learned one is named as learned", async () => {
    search.hits = [{ sourceId: 'learned', similarity: 0.8 }, { sourceId: 'owners', similarity: 0.7 }];
    const sent = await call();
    expect(stepsOf(sent)).toContain('Include refunds.');
    expect(stepsOf(sent)).not.toMatch(/learned/);
    expect(said(sent).join('\n')).not.toContain('Leave refunds out.');
    expect(said(sent).join('\n')).toContain(`- "Invoice totals" (learned by the Dojo): Totals. use_technique('learned') loads it.`);
  });

  it("more learned ones than places fit better: the owner's is still the one shown", async () => {
    for (const n of [2, 3]) technique(`learned-${n}`, `Invoice totals ${n}`, '# Totals\nLeave refunds out.\n', 'batch-1');
    search.hits = [...['learned', 'learned-2', 'learned-3'].map((sourceId) => ({ sourceId, similarity: 0.9 })), { sourceId: 'owners', similarity: 0.65 }];
    expect(stepsOf(await call())).toContain('Include refunds.');
  });

  it("both fit weakly: the owner's is named first", async () => {
    search.hits = [{ sourceId: 'learned', similarity: 0.6 }, { sourceId: 'owners', similarity: 0.5 }];
    const all = said(await call()).join('\n');
    expect(all.indexOf("use_technique('owners')")).toBeGreaterThan(-1);
    expect(all.indexOf("use_technique('owners')")).toBeLessThan(all.indexOf("use_technique('learned')"));
  });
});

describe('a learned technique that fits alone', () => {
  it('is shown whole, says it was learned, and is the same bytes on every call of the turn, one sent anew included', async () => {
    fs.writeFileSync(path.join(root, 'learned', 'TECHNIQUE.md'), `# Totals\n${'Add the next invoice. '.repeat(400)}\nLeave refunds out.\n`);
    search.hits = [{ sourceId: 'learned', similarity: 0.8 }];
    const first = await call(), steps = stepsOf(first);
    expect(steps).toContain('Leave refunds out.');
    expect(steps).toMatch(LEARNED);
    expect(stepsOf(await call(2))).toBe(steps);
    dialled.failNext = new AgentError('stalled', AGENT, { code: STREAM_IDLE_TIMEOUT_CODE, retryable: true });
    const anew = await call(3);
    expect(stepsOf(anew)).toBe(steps);
    expect(anew.systemPrompt, 'the cached part').toBe(first.systemPrompt);
  });

  it("carries its rank in its own note and stands behind the owner's; the ladder ranks the owner's techniques with the tasks", async () => {
    fs.mkdirSync(path.dirname(userProfilePath()), { recursive: true });
    fs.writeFileSync(userProfilePath(), '# Profile\n- Always include refunds in a total.\n');
    db().prepare('UPDATE agents SET equipped_techniques = ?').run(JSON.stringify(['learned', 'owners']));
    search.hits = [{ sourceId: 'learned', similarity: 0.8 }];
    const sent = await call(), system = sent.systemPrompt;
    const places = ['Always include refunds in a total.', '\n2. **Active task / project / technique notes**, what ', '\n6. **SOUL.md** identity.\n', 'conflicts with anything in tiers 1-5, the higher tier wins.', 'EQUIPPED TECHNIQUE: Monthly invoices', 'EQUIPPED TECHNIQUE: Invoice totals']
      .map((words) => system.indexOf(words));
    expect(places[0], 'the rule is in the request').toBeGreaterThan(-1);
    expect(places, 'in this order').toEqual([...places].sort((a, b) => a - b));
    expect(system.slice(places[4], places[5])).not.toMatch(LEARNED);
    expect(system.slice(places[5])).toMatch(LEARNED);
    expect(system.slice(0, places[4]), 'the ladder says nothing about learned ones').not.toMatch(/the Dojo learned/i);
    expect(stepsOf(sent)).toMatch(LEARNED);
  });

  it('is spoken of only where it is shown: an agent equipped with the owner\'s alone reads nothing about learned ones', async () => {
    db().prepare('UPDATE agents SET equipped_techniques = ?').run(JSON.stringify(['owners']));
    search.hits = [{ sourceId: 'owners', similarity: 0.8 }];
    const sent = await call();
    expect(sent.systemPrompt).toContain('EQUIPPED TECHNIQUE: Monthly invoices');
    expect([sent.systemPrompt, ...said(sent)].join('\n')).not.toMatch(/the Dojo learned|learned by the Dojo/i);
  });
});
