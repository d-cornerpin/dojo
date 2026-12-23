// On a call the engine speaks a short filler while tools run so the caller is not left in silence, but words the
// agent wrote beside the tool call are its own opener and no filler may land after them. Driven through the
// post-call span with a live call and the dashboard voice socket as recording stand-ins.
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';

const broadcastSpy = vi.fn();
const insertSpy = vi.fn();
vi.mock('../../../../../gateway/ws.js', () => ({ broadcast: (...a: unknown[]) => broadcastSpy(...a) }));
vi.mock('../../../../../memory/message-store.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  insertMessageIfAbsent: (...a: unknown[]) => insertSpy(...a), insertEngineEventIfAbsent: vi.fn(),
}));
vi.mock('../../../../../services/presence.js', () => ({ getPresence: () => 'away' }));

/** A live call on the wire: records the phrases it is asked to say. */
const queued: string[] = [];
const liveCall = { isEnded: () => false, queueAgentSay: (phrase: string) => { queued.push(phrase); } };
vi.mock('../../../../../twilio/call-session.js', () => ({
  getCallSession: (callSid: string) => (callSid === 'call-live' ? liveCall : null),
}));

/** The dashboard voice socket with an open burst: every filler push lands. */
const pushed: string[] = [];
vi.mock('../../../../../voice/voice-ws.js', () => ({
  pushVoiceFiller: (_agentId: string, phrase: string) => { pushed.push(phrase); return true; },
}));

import { runMigrations } from '../../../../../db/migrations.js';
import { getDb } from '../../../../../db/connection.js';
import { endTurn, modelSays } from './post-call-kit.js';
import type { AgentTurnState } from '../../../state.js';

beforeAll(() => {
  runMigrations();
  getDb().prepare("INSERT OR IGNORE INTO agents (id, name, status, classification) VALUES (?, 'the agent', 'idle', 'sensei')").run('courier');
});

const countTc = { id: 'call-count', name: 'bash', arguments: { command: 'ls' } };

/** One round of the turn: the agent says `text` and calls a tool; `over` replaces context fields. */
const toolRound = (
  text: string, sharedTurnCtx: Record<string, unknown>, over: Record<string, unknown> = {}, liveState?: AgentTurnState,
) => endTurn(text, [], undefined, {}, {
  turnCtx: sharedTurnCtx,
  result: { content: text, toolCalls: [countTc], inputTokens: 10, outputTokens: 5, stopReason: 'tool_use' },
  ...over,
}, liveState);

const phoneCtx = (over: Record<string, unknown> = {}) => ({
  agentId: 'courier', kind: 'user', convKey: 'ck-1', conversationId: 'conv-1',
  replyFiles: [], voiceFillerFired: false, phoneStreamCallSid: 'call-live', ...over,
});
const voiceCtx = (over: Record<string, unknown> = {}) => phoneCtx({ phoneStreamCallSid: null, ...over });
const PHONE = { inboundChannel: 'phone' };
const DASH_VOICE = { latestUserSource: 'voice' };

beforeEach(() => {
  queued.length = 0; pushed.length = 0; insertSpy.mockClear(); broadcastSpy.mockClear();
  modelSays(null);
});

describe("no filler follows the agent's own line", () => {
  it('on a call, text beside the tool call speaks for itself: the caller hears no filler', async () => {
    await toolRound('Let me check that.', phoneCtx(), PHONE);
    expect(queued).toEqual([]);
  });

  it("the same turn's next silent round adds no filler after the line the agent already spoke", async () => {
    const shared = phoneCtx();
    const first = await toolRound('Let me check that.', shared, PHONE);
    await toolRound('', shared, PHONE, first.state);
    expect(queued).toEqual([]);
  });

  it('on a call, a round with no text of its own still gets its one filler', async () => {
    await toolRound('', phoneCtx(), PHONE);
    expect(queued).toHaveLength(1);
  });

  it('a mood mark beside the tool call is not a spoken line, so the filler still plays', async () => {
    await toolRound('((mood: calm))', phoneCtx(), PHONE);
    expect(queued).toHaveLength(1);
  });

  it('on dashboard voice, text beside the tool call needs no push; a silent round gets exactly one', async () => {
    await toolRound('Let me check that.', voiceCtx(), DASH_VOICE);
    expect(pushed).toEqual([]);
    const first = await toolRound('', voiceCtx(), DASH_VOICE);
    expect(pushed).toHaveLength(1);
    void first;
  });
});
