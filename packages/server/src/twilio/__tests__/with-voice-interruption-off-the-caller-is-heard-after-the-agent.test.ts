// With Voice interruption off (the unset default) the agent is never cut off: a caller talking over its sentence
// lets it talk on, and the transcribed words still reach the agent once the turn ends.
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
const quiet = Buffer.alloc(160, 0xff).toString('base64');  // mu-law 0xff is silence

const say = 'The weather tomorrow will be sunny.';
const request = 'add milk to the shopping list please';

beforeEach(() => {
  vi.useFakeTimers();
  sent.length = 0; config.rows = []; stt.text = '';
  handleMessageMock.mockClear(); transcribeMock.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

describe('with Voice interruption off the caller is heard after the agent', () => {
  it('a caller talking over the sentence cuts nothing off and still gets an answer', async () => {
    // voice.barge_in_enabled unset: the dashboard's default, off.
    stt.text = request;
    const s = new CallSession({
      callSid: 'CA778', streamSid: 'MZ8', direction: 'outbound',
      fromNumber: '+12025550119', toNumber: '+12025550121', send: (m: string) => { sent.push(m); },
    });
    s.start();
    expect(await s.queueAgentSay(say)).toBe(true);
    await vi.advanceTimersByTimeAsync(40);
    const before = sent.filter((m) => JSON.parse(m).event === 'media').length;
    expect(before).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 12; i++) await s.frame(loud);   // 240 ms of the caller talking over the sentence
    expect(transcribeMock).not.toHaveBeenCalled();      // the words wait for the turn to end
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.filter((m) => JSON.parse(m).event === 'media').length).toBeGreaterThan(before);   // the agent talks on
    const lines = (s as unknown as { transcript: Array<{ text: string }> }).transcript;
    expect(lines.some((e) => e.text.includes('not heard'))).toBe(false);   // nothing was dropped
    for (let i = 0; i < 35; i++) await s.frame(quiet);   // the pause ends the turn
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    expect(String(handleMessageMock.mock.calls[0][1])).toContain(request);   // the words reached the agent
  });

  it('"yeah" said over the sentence reaches the agent with interruption off', async () => {
    // voice.barge_in_enabled unset: the agent is never cut off, and an ack said over it is never suppressed.
    stt.text = 'yeah';
    const s = new CallSession({
      callSid: 'CA779', streamSid: 'MZ9', direction: 'outbound',
      fromNumber: '+12025550119', toNumber: '+12025550121', send: (m: string) => { sent.push(m); },
    });
    s.start();
    expect(await s.queueAgentSay(say)).toBe(true);
    await vi.advanceTimersByTimeAsync(40);
    for (let i = 0; i < 12; i++) await s.frame(loud);   // 240 ms of "yeah" over the sentence
    for (let i = 0; i < 35; i++) await s.frame(quiet);  // the pause ends the turn
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    expect(String(handleMessageMock.mock.calls[0][1])).toContain('yeah');   // the ack reached the agent
  });
});
