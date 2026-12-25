// Agent speech still queued when the call ends is written into the transcript as not heard, with the true reason.
const handleMessageMock = vi.hoisted(() => vi.fn(async () => {}));
const insertMock = vi.hoisted(() => vi.fn());
const endCallMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const stt = vi.hoisted(() => ({ text: '' }));
vi.mock('../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: async () => ({ text: stt.text }),
}));

vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogBroadcast: noop, readLogEntries: () => [],
  };
});

vi.mock('../../db/connection.js', () => ({
  getDb: () => ({ prepare: vi.fn(() => ({ run: vi.fn() })) }),
  closeDb: vi.fn(),
  getDbPath: () => '',
}));

vi.mock('../../config/platform.js', () => ({
  getPrimaryAgentId: () => 'primary',
  getOwnerName: () => 'the owner',
}));

vi.mock('../auth.js', () => ({
  getTwilioConfig: () => ({ voiceMaxMinutesPerCall: 1 }),
}));

vi.mock('../client.js', () => ({ endCall: endCallMock }));

vi.mock('../audio-codec.js', () => ({
  decodeTwilioFrame: vi.fn(), chunkForTwilio: vi.fn(),
  muLawEncode: vi.fn(), float32ToInt16At8k: vi.fn(), createBiquadState: () => ({}),
  applyAntiAliasLP: vi.fn(),
}));

vi.mock('../../memory/conversations.js', () => ({ resolveOrCreateConversation: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: handleMessageMock }) }));
vi.mock('../../services/channel-safe-senders.js', () => ({ getTwilioVoiceSafeCallers: vi.fn() }));
vi.mock('../../services/imessage-bridge.js', () => ({ addressesMatch: vi.fn() }));
vi.mock('../../tools/inbound-fences.js', () => ({ callUtteranceText: vi.fn() }));
vi.mock('../../agent/v2/inbound-channel.js', () => ({ recordInboundMeta: vi.fn() }));
vi.mock('../../work/ask-title.js', () => ({ insertInboundMessageIfAbsent: insertMock }));
vi.mock('../../agent/v2/outbound.js', () => ({
  recordAtDoor: vi.fn(), recordedId: vi.fn(), recordHeld: vi.fn(),
}));
vi.mock('../../agent/access/read.js', () => ({ mayUseChannel: vi.fn() }));

import { CallSession, registerCallSession, endCallSession } from '../call-session.js';

type Line = { at: string; speaker: 'caller' | 'agent'; text: string };
type Inside = { started: boolean; transcript: Line[]; ttsQueue: { text: string }[] };
const build = (): CallSession => new CallSession({
  callSid: 'CA889', streamSid: 'MZ9', direction: 'inbound',
  fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
});
const inside = (s: CallSession): Inside => s as unknown as Inside;
const withQueuedSpeech = (): CallSession => {
  const s = build();
  registerCallSession(s);
  inside(s).started = true;
  inside(s).ttsQueue.push({ text: 'Goodbye now.' });
  return s;
};
const unheardLine = (s: CallSession): string => inside(s).transcript.map((t) => t.text).find((t) => t.startsWith('(not heard')) ?? '';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  endCallSession('CA889', 'test-end');
  vi.useRealTimers();
});

describe('the unheard words of an ended call', () => {
  it('say the call was ended after the goodbye when the goodbye timer ended it', async () => {
    const s = withQueuedSpeech();
    s.requestSoftHangup('agent_ended');
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.isEnded()).toBe(true);
    expect(unheardLine(s)).toContain('not heard, the call was ended after the goodbye');
    expect(unheardLine(s)).not.toContain('the caller hung up');
  });

  it('say the caller hung up when the line closed', () => {
    const s = withQueuedSpeech();
    endCallSession('CA889', 'ws_closed');
    expect(unheardLine(s)).toContain('not heard, the caller hung up');
  });

  it('say the call was not answered when nobody picked up', () => {
    const s = withQueuedSpeech();
    inside(s).started = false;
    endCallSession('CA889', 'no-answer');
    expect(unheardLine(s)).toContain('not heard, the call was not answered');
  });

  it('say the caller hung up when the status callback ended it', () => {
    const s = withQueuedSpeech();
    endCallSession('CA889', 'completed');
    expect(unheardLine(s)).toContain('not heard, the caller hung up');
  });
});
