// A phantom phrase the speech model invents in silence ("Thanks for watching.") starts nothing on the
// dashboard's voice: the text is never submitted, and the socket goes back to listening.
import { describe, it, expect, vi, afterEach } from 'vitest';

const heard: string[] = [];
const doneness: number[] = [];
const submitted: string[] = [];
const sent: Array<Record<string, unknown>> = [];

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', () => ({ isHumeConfigured: () => false, HumeStreamSession: class {} }));
vi.mock('../tts-service.js', async (orig) => ({
  ...(await orig<typeof import('../tts-service.js')>()),
  loadKokoro: async () => ({}),
  isKokoroLoaded: () => true,
}));
vi.mock('../stt-service.js', () => ({
  transcribeBuffer: async () => ({ text: heard.shift() ?? '', durationMs: 1 }), ensureSttReady: async () => {},
  DEFAULT_STT_MODEL_KEY: 'moonshine-base', parseSttModelKey: () => ({ kind: 'moonshine' }), pcmFloatToWav: () => Buffer.from('wav'),
}));
vi.mock('../smart-turn.js', () => ({
  predictTurnComplete: async () => doneness.shift() ?? 0.9, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {},
}));
vi.mock('../custom-voices.js', () => ({ checkCustomVoiceUsable: () => ({ ok: true }) }));
vi.mock('../model-manager.js', () => ({ KOKORO_MODEL_ID: 'k' }));
vi.mock('../../agent/runtime.js', () => ({ preemptAgentForUrgentMessage: () => {} }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, onBroadcast: () => () => {} }));
vi.mock('../../gateway/routes/chat.js', () => ({
  submitUserMessage: async (_a: string, text: string) => { submitted.push(text); return { ok: true, messageId: 'm1' }; },
}));
vi.mock('../../config/loader.js', () => ({ getJwtSecret: () => 'secret' }));
vi.mock('../../config/platform.js', () => ({ getPrimaryAgentName: () => 'Agent' }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '' }));
vi.mock('../../memory/message-store.js', () => ({ markSpokenAloud: () => 0 }));
vi.mock('../../db/connection.js', () => ({
  getDb: () => ({ prepare: () => ({ all: () => [], get: () => undefined, run: () => ({}) }) }),
}));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }) };
});

const jwt = (await import('jsonwebtoken')).default;
const { verifyAndOpenVoiceSession, handleVoiceMessage, closeVoiceSession } = await import('../voice-ws.js');

const ws = { send: (s: unknown) => { if (typeof s === 'string') sent.push(JSON.parse(s) as Record<string, unknown>); }, close: () => {} };
const control = (type: string): Promise<void> => handleVoiceMessage(ws as never, JSON.stringify({ type }));
const audio = (): Promise<void> => handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));

afterEach(() => { closeVoiceSession(ws as never); vi.useRealTimers(); });

describe('a phantom phrase in dashboard voice starts nothing', () => {
  it('the phantom phrase is not submitted and the socket goes back to listening', async () => {
    vi.useFakeTimers();
    verifyAndOpenVoiceSession(ws as never, jwt.sign({ userId: 'u1' }, 'secret'), 'agent-1');
    heard.push('Thanks for watching.');
    doneness.push(0.9);
    sent.length = 0;

    await control('utterance_start'); await audio(); await control('utterance_end');
    await vi.advanceTimersByTimeAsync(500);

    expect(submitted).toEqual([]);
    expect(sent).toContainEqual({ type: 'voice:state', agentId: 'agent-1', state: 'listening' });
  });
});
