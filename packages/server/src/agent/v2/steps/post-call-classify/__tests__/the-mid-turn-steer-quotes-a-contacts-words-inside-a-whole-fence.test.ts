// The steer quotes a mid-turn arrival's words. A contact's stored row is an EXTERNAL fence, so a flat
// 200-character cut slices through the head and drops the END line: the unclosed head makes the engine's
// own following sentences read to the model as outside text. The quoted words must come back inside a
// whole fence; plain words (the owner, an approved person) stay quoted as plain words.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb: { current: Database.Database | null } = { current: null };
vi.mock('../../../../../db/connection.js', async () => {
  const os = await import('node:os');
  const path = await import('node:path');
  return {
    getDb: () => {
      if (!mockDb.current) throw new Error('test DB not initialized');
      return mockDb.current;
    },
    closeDb: vi.fn(),
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-quoted-whole-fence', 'dojo.db'),
  };
});

vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));

const owedArrivals: { current: Array<{ id: string; content: string }> } = { current: [] };
vi.mock('../../../counterparty.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getOwedMidTurnArrivals: () => owedArrivals.current,
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { initState, type AgentTurnState } from '../../../state.js';
import { runOwedInterrupt } from '../owed-interrupt.js';
import { fenceExternal, fenceEnd, fenceRanges } from '../../../../../tools/external-content.js';
import type { PostCallClassifyContext, PostCallScratch } from '../index.js';

const AGENT = 'courier';
const CONV = 'conv-1';
const TURN = 4690;

const db = (): Database.Database => mockDb.current!;

beforeEach(() => {
  const d = new Database(':memory:');
  d.pragma('foreign_keys = ON');
  mockDb.current = d;
  runMigrations();
  d.pragma('foreign_keys = ON');
  d.prepare(`INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')`).run(AGENT);
  d.prepare(`INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')`).run(AGENT);
  owedArrivals.current = [];
});

function freshState(over: Partial<AgentTurnState> = {}): AgentTurnState {
  const s = initState({
    agentId: AGENT, contextWindow: 100_000, isAutoRouted: false,
    configuredModelId: 'floor', turnNumber: TURN,
  } as never);
  return { ...s, ...over } as AgentTurnState;
}

function ctxFor(over: Partial<PostCallClassifyContext> = {}): PostCallClassifyContext {
  return {
    agentId: AGENT,
    turnCtx: { conversationId: CONV, root: undefined },
    turnNumber: TURN,
    db: db(),
    agent: { id: AGENT, name: 'Courier' },
    counterparty: { kind: 'user', relation: 'owner', channel: 'dashboard' },
    counterpartyIsAgentSender: false,
    chosenConvKey: 'ck-1',
    hasUnansweredUser: true,
    triggerRow: null,
    isA2ATurn: false,
    isEngineTurn: false,
    isHumanContinuation: false,
    mostRecentIsA2A: false,
    mostRecentInbound: undefined,
    pendingEngineEvent: null,
    unrepliedAssign: null,
    a2aReplyContext: null,
    a2aReplyAssignMessageId: null,
    settledContextWakeTurn: false,
    waitingConvs: [],
    inboundChannel: 'dashboard',
    latestUserSource: null,
    lastUserMessageContent: null,
    configuredModelId: 'floor',
    turnStartedAt: new Date(Date.now() - 60_000).toISOString(),
    messageId: 'msg-live',
    result: { content: null, toolCalls: [{ id: 'tc-1', name: 'file_read', arguments: {} }], inputTokens: 1, outputTokens: 1, stopReason: 'tool_use' },
    reArmIfStrandedNoAnswer: vi.fn(),
    noteTerminalAnswer: vi.fn(),
    deliverEngineUserAck: vi.fn(async () => undefined),
    startAckRepliedNow: () => false,
    ...over,
  } as unknown as PostCallClassifyContext;
}

function scratchFor(over: Partial<PostCallScratch> = {}): PostCallScratch {
  return {
    persistedContent: null,
    interAgentTurn: false,
    deliberateSurfaceTurn: false,
    deliveredAsStartLine: false,
    hasXmlFallbackTools: false,
    effectiveModelIdForPersist: 'floor',
    ...over,
  };
}

// The steer reaches the model on the queue and is filed as the durable system row; this reads the row.
const persistedSteer = (): string => {
  const row = db().prepare(
    `SELECT content FROM messages WHERE agent_id = ? AND role = 'system' ORDER BY seq DESC LIMIT 1`,
  ).get(AGENT) as { content: string } | undefined;
  return row!.content;
};

const steerWith = async (content: string): Promise<string> => {
  owedArrivals.current = [{ id: 'm-b', content }];
  await runOwedInterrupt(freshState({ loopCount: 3 }), ctxFor(), scratchFor({ persistedContent: 'Answer.' }));
  return persistedSteer();
};

// A contact's inbound row, shaped as `inbound-fences.ts` writes it: fenced, addressed to the agent.
const SENTENCE = 'The laundry key is under the third flowerpot by the porch steps.';
const CONTACT_ROW = fenceExternal(
  'text message', 'a dashboard contact',
  `${SENTENCE} It keeps arriving while a turn is busy, and a contact row is stored fenced, so a flat cut through it would leave the head open and the model would read the engine's own following sentences as outside text.`,
  { addressedToAgent: true },
);

describe('the mid-turn steer quotes a contact\'s words inside a whole fence', () => {
  it('the quoted contact words sit in one fence that carries its END line', async () => {
    expect(CONTACT_ROW.replace(/\s+/g, ' ').trim().length).toBeGreaterThan(200); // the cut bites the body
    const text = await steerWith(CONTACT_ROW);
    const ranges = fenceRanges(text);
    expect(ranges).toHaveLength(1);
    expect(text).toContain(fenceEnd(ranges[0].kind, ranges[0].code));
  });

  it('the fenced body begins with the contact\'s own sentence, not the fence head', async () => {
    const text = await steerWith(CONTACT_ROW);
    const [r] = fenceRanges(text);
    expect(text.slice(r.bodyStart, r.bodyEnd).startsWith(SENTENCE)).toBe(true);
  });

  it('the engine\'s own sentences after the quote stand outside every fence', async () => {
    const text = await steerWith(CONTACT_ROW);
    expect(fenceRanges(text)).toHaveLength(1);
    const tail = text.indexOf('Do NOT answer');
    expect(tail).toBeGreaterThan(-1);
    expect(fenceRanges(text).every((r) => tail >= r.endEnd)).toBe(true);
  });

  it('an owner\'s plain arrival is quoted as plain words, unchanged', async () => {
    const text = await steerWith('Turn the music down a notch.');
    expect(text).toContain('"Turn the music down a notch."');
    expect(fenceRanges(text)).toHaveLength(0);
  });
});
