// A reply is stored, and shown in the chat, under the name of the model that really wrote it.
// The budget redirect moves the call to a free model inside `callModel`, which the turn never
// hears from the turn state; the only place it learns is the turn's bag, `dialledModelId`.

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
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-reply-model-test', 'dojo.db'),
  };
});

const frames: Array<Record<string, unknown>> = [];
vi.mock('../../../../../gateway/ws.js', () => ({
  broadcast: (e: Record<string, unknown>) => { frames.push(e); },
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { initState, type AgentTurnState } from '../../../state.js';
import { runPersistAssistant } from '../persist-assistant.js';
import type { PostCallClassifyContext, PostCallScratch } from '../index.js';

const AGENT = 'courier';
const TURN = 77;
const REPLY = 'Hello there.';

function ctxFor(stateModelId: string, dialledModelId: string | null): PostCallClassifyContext {
  return {
    agentId: AGENT,
    turnCtx: {
      agentId: AGENT, conversationId: null, turnNumber: TURN,
      deferredUserReplyWithTools: null, root: null, dialledModelId,
    } as never,
    turnNumber: TURN, db: mockDb.current,
    agent: { id: AGENT, name: 'Courier' } as never,
    counterparty: { kind: 'user', name: 'Householder', relation: 'owner', channel: 'dashboard' } as never,
    counterpartyIsAgentSender: false,
    hasUnansweredUser: true,
    inboundChannel: 'dashboard', latestUserSource: null,
    configuredModelId: 'floor', messageId: 'msg-1',
    noteTerminalAnswer: vi.fn(),
    deliverEngineUserAck: vi.fn(),
    startAckRepliedNow: () => false,
    result: { content: REPLY, toolCalls: [], reasoningContent: null } as unknown as PostCallClassifyContext['result'],
  } as unknown as PostCallClassifyContext;
}

const scratchFor = (): PostCallScratch => ({
  persistedContent: REPLY, interAgentTurn: false, deliberateSurfaceTurn: false,
  deliveredAsStartLine: false, hasXmlFallbackTools: false, effectiveModelIdForPersist: 'floor',
} as PostCallScratch);

/** Runs the persist step and reads back the two places the reply's model lands. */
async function persist(modelId: string, dialledModelId: string | null): Promise<{ row: unknown; frame: unknown }> {
  const state: AgentTurnState = initState({ agentId: AGENT, configuredModelId: modelId } as never);
  await runPersistAssistant(state, ctxFor(modelId, dialledModelId), scratchFor());
  const row = mockDb.current!.prepare('SELECT model_id FROM messages WHERE id = ?')
    .get('msg-1') as { model_id: string } | undefined;
  const frame = frames.find((f) => f.type === 'chat:chunk' && f.done === true);
  return { row: row?.model_id, frame: frame?.modelId };
}

beforeEach(() => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  mockDb.current = db;
  runMigrations();
  db.prepare(
    `INSERT INTO agents (id, name, status, session_started_at) VALUES (?, 'Courier', 'idle', '1970-01-01')`,
  ).run(AGENT);
  frames.length = 0;
});

describe('a reply names the model that really wrote it', () => {
  it('a call moved to a free model by the budget redirect is stored and shown under that free model', async () => {
    const { row, frame } = await persist('paid-y', 'free-x');
    expect(row).toBe('free-x');
    expect(frame).toBe('free-x');
  });

  it('a routed turn whose dial picked the agent\'s model is unchanged', async () => {
    const { row } = await persist('model-x', 'model-x');
    expect(row).toBe('model-x');
  });

  it('nothing dialled recorded, the reply keeps the model the turn chose', async () => {
    const { row } = await persist('paid-y', null);
    expect(row).toBe('paid-y');
  });
});