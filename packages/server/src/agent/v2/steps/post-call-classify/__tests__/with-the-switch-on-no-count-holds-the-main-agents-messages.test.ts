// WITH THE OWNER'S INITIATIVE SWITCH ON, NO FIXED COUNT DECIDES THAT THE MAIN AGENT'S UNPROMPTED MESSAGE
// STAYS IN CHAT: it sees what it told the owner, why, and how he reacted, and judges. The count is left for
// every other agent, and for the main agent while the switch is off.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
    getDbPath: () => path.join((process.env.DOJO_TEST_HOME_ROOT || os.tmpdir()), 'dojo-initiative-no-count', 'dojo.db'),
  };
});
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: () => { /* no-op */ } }));
vi.mock('../../../../../agent/a2a-transport.js', () => ({ deliverA2AMessage: async () => ({ delivered: true, threadId: 't' }) }));

import { runMigrations } from '../../../../../db/migrations.js';
import { clearPlatformConfigCache } from '../../../../../config/platform.js';
import { setConfigValue } from '../../../../../config/config-value.js';
import { initState, type AgentTurnState } from '../../../state.js';
import { runCloseoutFloors } from '../closeout-floors.js';
import { bumpProactiveSendStreak, getProactiveSendStreak, resetProactiveSendStreak, PROACTIVE_SEND_DEMOTE_THRESHOLD } from '../../../proactive-budget.js';
import type { PostCallClassifyContext, PostCallScratch } from '../index.js';

const HELPER = 'helper-agent';
const MAIN = 'main-agent';
const TURN = 61;
const LINE = 'The repair quote came in: 400 dollars, two days at the shop.';
const PUSH_HELD = "the owner has not answered the agent's last unprompted messages";
const SEND = [{ id: 't1', name: 'imessage_send', arguments: { recipient: '+15550009999', message: 'Shoot moved' } }];
const db = (): Database.Database => mockDb.current!;

function state(agentId: string, over: Partial<AgentTurnState> = {}): AgentTurnState {
  const s = initState({ agentId, contextWindow: 100_000, isAutoRouted: false, configuredModelId: 'floor', turnNumber: TURN } as never);
  return { ...s, turnStartMs: Date.now() - 30_000, ...over } as AgentTurnState;
}
function ctx(agentId: string, toolCalls: readonly unknown[] = []): PostCallClassifyContext {
  return {
    agentId, turnNumber: TURN, db: db(), messageId: 'msg-live',
    turnCtx: { conversationId: null, root: undefined },
    settledContextWakeTurn: true, hasUnansweredUser: false,
    result: { content: LINE, toolCalls, inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' },
  } as unknown as PostCallClassifyContext;
}
const scratch = (): PostCallScratch => ({
  persistedContent: LINE, interAgentTurn: false, deliberateSurfaceTurn: false, deliveredAsStartLine: false,
  hasXmlFallbackTools: false, effectiveModelIdForPersist: 'floor',
} as PostCallScratch);
const initiative = (value: 'on' | 'off'): void => setConfigValue('initiative', value);

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  for (const id of [HELPER, MAIN]) db().prepare("INSERT INTO agents (id, name, classification) VALUES (?, ?, 'apprentice')").run(id, id);
  setConfigValue('primary_agent_id', MAIN);   // a migration seeds this row with the placeholder id
  clearPlatformConfigCache();
  // The streak the count reaches after two unprompted pings: the third is the one at the threshold.
  for (const id of [HELPER, MAIN]) for (let i = 0; i < PROACTIVE_SEND_DEMOTE_THRESHOLD; i++) bumpProactiveSendStreak(id);
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

describe('with the switch on, no count holds the main agent\'s unprompted messages', () => {
  it('THE CHANGE: the main agent at the threshold is not held and not counted', () => {
    initiative('on');
    const c = ctx(MAIN);
    runCloseoutFloors(state(MAIN), c, scratch());
    expect(c.turnCtx.pushHeld).toBeUndefined();
    expect(getProactiveSendStreak(MAIN)).toBe(PROACTIVE_SEND_DEMOTE_THRESHOLD);
  });

  it('THE CHANGE: at zero the main agent\'s streak does not even start', () => {
    initiative('on');
    resetProactiveSendStreak(MAIN);
    const c = ctx(MAIN);
    runCloseoutFloors(state(MAIN), c, scratch());
    expect(c.turnCtx.pushHeld).toBeUndefined();
    expect(getProactiveSendStreak(MAIN)).toBe(0);
  });

  it('GUARD: with the switch off the main agent at the threshold is still held', () => {
    initiative('off');
    const c = ctx(MAIN);
    runCloseoutFloors(state(MAIN), c, scratch());
    expect(c.turnCtx.pushHeld).toBe(PUSH_HELD);
  });

  it('GUARD: with the switch on every other agent at the threshold is still held', () => {
    initiative('on');
    const c = ctx(HELPER);
    runCloseoutFloors(state(HELPER), c, scratch());
    expect(c.turnCtx.pushHeld).toBe(PUSH_HELD);
  });

  it('GUARD: the count with the switch off never holds a send made with a tool', () => {
    initiative('off');
    const c = ctx(MAIN, SEND);
    runCloseoutFloors(state(MAIN), c, scratch());
    expect(c.turnCtx.pushHeld).toBeUndefined();
    expect(getProactiveSendStreak(MAIN)).toBe(PROACTIVE_SEND_DEMOTE_THRESHOLD);
  });
});
