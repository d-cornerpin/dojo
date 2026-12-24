// A sound counts as speech only once it has lasted: the 80 ms echo a speakerphone bounces back must not cut the
// agent off nor reach the speech model, while a spoken request that lasts does cut it off when Voice interruption is on.
const handleMessageMock = vi.hoisted(() => vi.fn(async () => {}));
const stt = vi.hoisted(() => ({ text: '' }));
const transcribeMock = vi.hoisted(() => vi.fn(async () => ({ text: stt.text })));
const config = vi.hoisted((): { rows: Array<{ key: string; value: string }> } => ({ rows: [] }));
const sent = vi.hoisted((): string[] => []);
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: transcribeMock,
  DEFAULT_STT_MODEL_KEY: 'moonshine-base',
  parseSttModelKey: (key: string) => ({ kind: 'whisper' as const, size: key }),
}));
vi.mock('../tts-bridge.js', () => ({
  synthesizeForTwilio: async () => ({ pcm: new Float32Array(8000), sampleRate: 8000 }),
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
const echo = Buffer.alloc(160, 0xcf).toString('base64');    // a constant sample whose decoded RMS sits just above the VAD floor: what the speakerphone hands back
const quiet = Buffer.alloc(160, 0xff).toString('base64');   // mu-law 0xff is silence

const say = 'The weather tomorrow will be sunny.';
const request = 'add milk to the shopping list please';

const call = (): CallSession => {
  const s = new CallSession({
    callSid: 'CA777', streamSid: 'MZ7', direction: 'outbound',
    fromNumber: '+12025550119', toNumber: '+12025550121', send: (m: string) => { sent.push(m); },
  });
  s.start();
  return s;
};
const frames = async (s: CallSession, b64: string, n: number): Promise<void> => {
  for (let i = 0; i < n; i++) await s.frame(b64);
};
const mediaFrames = (): number => sent.filter((m) => JSON.parse(m).event === 'media').length;
const transcript = (s: CallSession): Array<{ speaker: string; text: string }> =>
  (s as unknown as { transcript: Array<{ speaker: string; text: string }> }).transcript;
// The agent's voice is queued and its first audio frames are on the wire.
const agentTalking = async (s: CallSession): Promise<number> => {
  expect(await s.queueAgentSay(say)).toBe(true);
  await vi.advanceTimersByTimeAsync(40);
  const sentSoFar = mediaFrames();
  expect(sentSoFar).toBeGreaterThanOrEqual(1);
  return sentSoFar;
};

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0; config.rows = []; stt.text = '';
  handleMessageMock.mockClear(); transcribeMock.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('a short echo does not cut the agent off, but real speech does', () => {
  it('an 80 ms echo burst starts nothing: the agent keeps talking and no words go to the speech model', async () => {
    config.rows = [{ key: 'voice.barge_in_enabled', value: 'true' }];
    stt.text = request;
    const s = call();
    const before = await agentTalking(s);
    await frames(s, echo, 4);   // 80 ms of quiet sound: the echo measured on the speakerphone
    expect(transcribeMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(mediaFrames()).toBeGreaterThan(before);   // nothing was dropped: the agent is still talking
    await frames(s, quiet, 35);   // a pause past even the quick patience: the turn would have ended
    expect(transcribeMock).not.toHaveBeenCalled();
    expect(handleMessageMock).not.toHaveBeenCalled();
    expect(transcript(s).some((e) => e.text.includes('not heard'))).toBe(false);
  });

  it('a request that lasts cuts the agent off once, and its words reach the agent', async () => {
    config.rows = [{ key: 'voice.barge_in_enabled', value: 'true' }];
    stt.text = request;
    const s = call();
    const before = await agentTalking(s);
    await frames(s, loud, 12);   // 240 ms of sound: speech, past the minimum length
    expect(transcript(s).some((e) => e.speaker === 'agent' && e.text.includes('not heard') && e.text.includes(say))).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(mediaFrames()).toBe(before);   // no audio follows the cut-off
    expect(JSON.parse(sent.at(-1)!)).toEqual({ event: 'clear', streamSid: 'MZ7' });   // and the phone drops what it still holds
    await frames(s, quiet, 35);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    expect(String(handleMessageMock.mock.calls[0][1])).toContain(request);
  });

  it('three short echo bursts 500 ms apart never add up to speech', async () => {
    config.rows = [
      { key: 'voice.barge_in_enabled', value: 'true' },
      { key: 'voice.vad_sensitivity', value: 'patient' },
    ];
    stt.text = request;
    const s = call();
    await agentTalking(s);
    for (let i = 0; i < 3; i++) {
      await frames(s, echo, 4);    // 80 ms of echo: too short to be speech on its own
      await frames(s, quiet, 25);  // 500 ms of quiet: a gap no patience setting ends the turn on
    }
    expect(transcript(s).some((e) => e.text.includes('not heard'))).toBe(false);
    expect(transcribeMock).not.toHaveBeenCalled();
  });
});
