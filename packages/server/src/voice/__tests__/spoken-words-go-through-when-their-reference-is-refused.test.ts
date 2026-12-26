// A reference the server cannot take never costs the spoken words: they go without it, and the page still hears
// which reference to take down.
import { describe, it, expect, vi, afterEach } from 'vitest';

const sent: unknown[][] = [];
const frames: Array<Record<string, unknown>> = [];

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', () => ({ isHumeConfigured: () => false, HumeStreamSession: class {} }));
vi.mock('../tts-service.js', async (orig) => ({ ...(await orig<typeof import('../tts-service.js')>()), loadPhonon: async () => ({}) }));
vi.mock('../stt-service.js', () => ({
  transcribeBuffer: async () => ({ text: 'The fast train, please.', durationMs: 1 }), ensureSttReady: async () => {},
  DEFAULT_STT_MODEL_KEY: 'moonshine-base', parseSttModelKey: () => ({ kind: 'moonshine' }), pcmFloatToWav: () => Buffer.from('wav'),
}));
vi.mock('../smart-turn.js', () => ({ predictTurnComplete: async () => 0.9, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../agent/runtime.js', () => ({ preemptAgentForUrgentMessage: () => {} }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, onBroadcast: () => () => {} }));
vi.mock('../../gateway/routes/chat.js', () => ({
  submitUserMessage: async (...args: unknown[]) => {
    if (args[5]) return { ok: false, status: 400, error: 'The message you are replying to cannot be answered in this chat.' };
    sent.push([args[1], args[5]]);
    return { ok: true, messageId: 'sent' };
  },
}));
vi.mock('../../config/loader.js', () => ({ getJwtSecret: () => 'secret' }));
vi.mock('../../config/platform.js', () => ({ getPrimaryAgentName: () => 'Agent' }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '' }));
vi.mock('../../memory/message-store.js', () => ({ markSpokenAloud: () => 0 }));
vi.mock('../../db/connection.js', () => ({ getDb: () => ({ prepare: () => ({ all: () => [], get: () => undefined, run: () => ({}) }) }) }));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return { createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }) };
});

const jwt = (await import('jsonwebtoken')).default;
const { verifyAndOpenVoiceSession, handleVoiceMessage, closeVoiceSession } = await import('../voice-ws.js');

const ws = { send: (data: unknown) => { if (typeof data === 'string') frames.push(JSON.parse(data)); }, close: () => {} };
const control = (msg: object): Promise<void> => handleVoiceMessage(ws as never, JSON.stringify(msg));

afterEach(() => { closeVoiceSession(ws as never); });

describe('spoken words whose reference is refused', () => {
  it('are sent without it, and no failure is reported', async () => {
    verifyAndOpenVoiceSession(ws as never, jwt.sign({ userId: 'u1' }, 'secret'), 'agent-1');
    await control({ type: 'utterance_start' });
    await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
    await control({ type: 'utterance_end', replyTo: 'gone' });
    await vi.waitFor(() => expect(frames.find((f) => f.type === 'voice:prompt_submitted')?.replyTo).toBe('gone'));
    expect(sent).toEqual([['The fast train, please.', undefined]]);
    expect(frames.filter((f) => f.type === 'voice:notice')).toEqual([]);
  });
});
