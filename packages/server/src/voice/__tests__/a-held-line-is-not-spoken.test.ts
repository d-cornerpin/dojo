// A line the engine holds as a working note is never spoken: a burst speaking it is cut and the client is told the
// burst ended early; a burst already on a later bubble (the answer) goes on.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import type { WsEvent } from '@dojo/shared';

const bus = new Set<(e: WsEvent) => void>();
const emit = (e: WsEvent): void => { for (const h of [...bus]) h(e); };
const sent: Array<Record<string, unknown>> = [];
const mockDb: { current: Database.Database | null } = { current: null };

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', () => ({ isHumeConfigured: () => false, HumeStreamSession: class {} }));
vi.mock('../tts-service.js', async (orig) => ({
  ...(await orig<typeof import('../tts-service.js')>()), loadKokoro: async () => ({}), isKokoroLoaded: () => true,
  async* synthesizeClauseStream(queue: AsyncIterable<string>) { for await (const c of queue) yield { text: c, pcm: new Float32Array(4), sampleRate: 24000 }; },
}));
vi.mock('../stt-service.js', () => ({ transcribeBuffer: async () => ({ text: '', durationMs: 1 }), ensureSttReady: async () => {}, DEFAULT_STT_MODEL_KEY: 'moonshine-base',
  parseSttModelKey: () => ({ kind: 'moonshine' }), pcmFloatToWav: () => Buffer.from('wav') }));
vi.mock('../smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../custom-voices.js', () => ({ checkCustomVoiceUsable: () => ({ ok: true }) }));
vi.mock('../../agent/runtime.js', () => ({ preemptAgentForUrgentMessage: () => {} }));
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: WsEvent) => emit(e), onBroadcast: (h: (e: WsEvent) => void) => { bus.add(h); return () => { bus.delete(h); }; }, stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../gateway/routes/chat.js', () => ({ submitUserMessage: vi.fn() }));
vi.mock('../../config/loader.js', () => ({ getJwtSecret: () => 'secret' }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '' }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, closeDb: vi.fn(), getDbPath: () => ':memory:' }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));

const jwt = (await import('jsonwebtoken')).default;
const { runMigrations } = await import('../../db/migrations.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { verifyAndOpenVoiceSession, closeVoiceSession } = await import('../voice-ws.js');

const ws = { send: (s: unknown) => { if (typeof s === 'string') sent.push(JSON.parse(s) as Record<string, unknown>); }, close: () => {} };
beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO agents (id, name, status, created_at, updated_at) VALUES ('agent-1', 'agent-1', 'idle', datetime('now'), datetime('now'))").run();
  mockDb.current.prepare("INSERT INTO messages (id, agent_id, role, content, channel, lane, created_at) VALUES ('m1', 'agent-1', 'user', 'a request', 'voice', 'owner', ?)").run(Date.now());
});
afterEach(() => { closeVoiceSession(ws as never); endTurnContext('agent-1'); mockDb.current?.close(); mockDb.current = null; });

describe('a held line is not spoken', () => {
  it('the burst is cut and ends with interrupted', async () => {
    verifyAndOpenVoiceSession(ws as never, `/voice?token=${jwt.sign({ userId: 'u1' }, 'secret')}&agentId=agent-1`);
    openTurnContext('agent-1').root = { kind: 'ask', id: 'm1', sourceMessageId: 'm1' };
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me check the calendar first', done: false });
    sent.length = 0;
    emit({ type: 'chat:workingnote', agentId: 'agent-1', messageId: 'r1', noteId: 'n1', content: 'Let me check the calendar first' } as WsEvent);
    expect(sent).toContainEqual(expect.objectContaining({ type: 'voice:tts_end', agentId: 'agent-1', interrupted: true }));
  });

  it('an earlier line held at turn end does not cut the answer being spoken', async () => {
    verifyAndOpenVoiceSession(ws as never, `/voice?token=${jwt.sign({ userId: 'u1' }, 'secret')}&agentId=agent-1`);
    openTurnContext('agent-1').root = { kind: 'ask', id: 'm1', sourceMessageId: 'm1' };
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me check.', done: true });
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r2', content: 'Friday is clear all day', done: false });
    sent.length = 0;
    emit({ type: 'chat:workingnote', agentId: 'agent-1', messageId: 'r1', noteId: 'n1', content: 'Let me check.' } as WsEvent);
    expect(sent.filter((m) => m.type === 'voice:tts_end')).toEqual([]);
  });
});
