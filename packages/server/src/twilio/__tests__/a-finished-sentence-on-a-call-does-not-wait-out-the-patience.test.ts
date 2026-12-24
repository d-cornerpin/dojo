// The patience setting is for a pause in mid-thought: a sentence Smart Turn hears as finished is answered after the
// quick pause, and any other one waits the full pause of the setting, here Patient.
const handleMessageMock = vi.hoisted(() => vi.fn(async (_agent: string, _content: string) => {}));
const transcribeMock = vi.hoisted(() => vi.fn(async (_wav: Buffer) => ({ text: 'add milk to the shopping list please' })));
const config = vi.hoisted(() => ({ rows: [{ key: 'voice.vad_sensitivity', value: 'patient' }] }));
const smartTurn = vi.hoisted(() => ({ predict: vi.fn<(pcm: Float32Array, rate: number) => Promise<number | null>>() }));
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../voice/smart-turn.js', () => ({
  predictTurnComplete: smartTurn.predict, TURN_COMPLETE_THRESHOLD: 0.8, warmUpSmartTurn: async () => {},
}));
vi.mock('../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: transcribeMock,
  DEFAULT_STT_MODEL_KEY: 'moonshine-base',
  parseSttModelKey: (key: string) => ({ kind: 'whisper' as const, size: key }),
}));
vi.mock('../../db/connection.js', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      run: vi.fn(),
      all: () => (sql.includes('FROM config') ? config.rows : []),
    }),
  }),
}));
vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogBroadcast: noop, readLogEntries: () => [],
  };
});
vi.mock('../../config/platform.js', () => ({
  getPrimaryAgentId: () => 'primary',
  getOwnerName: () => 'the owner',
  getPrimaryAgentName: () => 'the agent',
}));
vi.mock('../auth.js', () => ({ getTwilioConfig: () => ({ voiceMaxMinutesPerCall: 30 }) }));
vi.mock('../../memory/conversations.js', () => ({ resolveOrCreateConversation: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: handleMessageMock }) }));
vi.mock('../../services/channel-safe-senders.js', () => ({ getTwilioVoiceSafeCallers: vi.fn(), senderWakes: () => true }));
vi.mock('../../services/imessage-bridge.js', () => ({ addressesMatch: vi.fn() }));
vi.mock('../../tools/inbound-fences.js', () => ({
  callUtteranceText: vi.fn((_n: unknown, _d: unknown, text: string) => text),
}));
vi.mock('../../agent/v2/inbound-channel.js', () => ({ recordInboundMeta: vi.fn() }));
vi.mock('../../work/ask-title.js', () => ({ insertInboundMessageIfAbsent: vi.fn() }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: vi.fn(), recordedId: vi.fn(), recordHeld: vi.fn() }));
vi.mock('../../agent/access/read.js', () => ({ mayUseChannel: () => true }));

import { CallSession } from '../call-session.js';

const loud = Buffer.alloc(160, 0x00).toString('base64');   // mu-law 0x00 is a full-scale sample
const quiet = Buffer.alloc(160, 0xff).toString('base64');   // mu-law 0xff is silence

const call = (): CallSession => {
  const s = new CallSession({
    callSid: 'CA778', streamSid: 'MZ8', direction: 'outbound',
    fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
  });
  s.start();
  return s;
};
/** The caller speaks, or is quiet, for so many milliseconds; the first quiet frame still carries the end of the sound. */
const hear = async (s: CallSession, b64: string, ms: number): Promise<void> => {
  for (let i = 0; i < ms / 20; i++) await s.frame(b64);
};

beforeEach(() => { handleMessageMock.mockClear(); transcribeMock.mockClear(); smartTurn.predict.mockReset(); });

describe('a finished sentence on a call does not wait out the patience', () => {
  it('a finished sentence reaches the agent after the quick pause, once', async () => {
    smartTurn.predict.mockResolvedValue(0.9);
    const s = call();
    await hear(s, loud, 400);
    await hear(s, quiet, 580);
    expect(handleMessageMock).not.toHaveBeenCalled();
    await hear(s, quiet, 60);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    await hear(s, quiet, 2000);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    expect(smartTurn.predict).toHaveBeenCalledTimes(1);
    s.end('completed');
  });

  it.each([{ answer: 0.1, title: 'an unfinished sentence' }, { answer: null, title: 'a sentence no model could judge' }])(
    '$title waits the full pause of the setting', async ({ answer }) => {
      smartTurn.predict.mockResolvedValue(answer);
      const s = call();
      await hear(s, loud, 400);
      await hear(s, quiet, 1480);
      expect(handleMessageMock).not.toHaveBeenCalled();
      await hear(s, quiet, 60);
      expect(handleMessageMock).toHaveBeenCalledTimes(1);
      s.end('completed');
    });

  it('an answer that comes after the caller went on ends nothing, and both halves are one message', async () => {
    let answerFirst: (p: number) => void = () => {};
    smartTurn.predict.mockImplementationOnce(() => new Promise((r) => { answerFirst = r; })).mockResolvedValue(0.1);
    const s = call();
    await hear(s, loud, 400);
    await hear(s, quiet, 700);
    await hear(s, loud, 400);
    answerFirst(0.9);
    await hear(s, quiet, 1480);
    expect(handleMessageMock).not.toHaveBeenCalled();
    await hear(s, quiet, 60);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    const wavBytes = transcribeMock.mock.calls[0][0].length;
    expect(wavBytes).toBeGreaterThan(2.9 * 16000 * 2);   // the sound of both halves, 16-bit at 16 kHz
    s.end('completed');
  });
});
