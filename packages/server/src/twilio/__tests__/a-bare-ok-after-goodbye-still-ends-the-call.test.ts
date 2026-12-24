// A caller's first sound cancels the goodbye hang-up; when those words turn out to be a bare
// acknowledgement the call must end again, and only real words keep it open.
const handleMessageMock = vi.hoisted(() => vi.fn(async () => {}));
const insertMock = vi.hoisted(() => vi.fn());
const endCallMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const stt = vi.hoisted(() => ({ text: '' }));
vi.mock('../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: async () => ({ text: stt.text }),
  DEFAULT_STT_MODEL_KEY: 'moonshine-base',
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
  getPrimaryAgentName: () => 'Agent',
}));

vi.mock('../auth.js', () => ({
  getTwilioConfig: () => ({ voiceMaxMinutesPerCall: 1 }),
}));

vi.mock('../client.js', () => ({ endCall: endCallMock }));

vi.mock('../audio-codec.js', () => ({
  decodeTwilioFrame: vi.fn(), encodeForTwilio: vi.fn(), chunkForTwilio: vi.fn(),
  muLawEncode: vi.fn(), float32ToInt16At8k: vi.fn(), createBiquadState: () => ({}),
  applyAntiAliasLP: vi.fn(),
}));

vi.mock('../../memory/conversations.js', () => ({ resolveOrCreateConversation: vi.fn() }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: handleMessageMock }) }));
vi.mock('../../services/channel-safe-senders.js', () => ({ getTwilioVoiceSafeCallers: vi.fn(), senderWakes: () => true }));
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
type Inside = {
  transcript: Line[];
  pendingHangupTimer: ReturnType<typeof setTimeout> | null;
  pendingHangupReason: string | null;
  spokeOver: boolean;
  handleUtterance(p: Float32Array, spokeOver?: boolean): Promise<void>;
};
const build = (): CallSession => new CallSession({
  callSid: 'CA888', streamSid: 'MZ8', direction: 'inbound',
  fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
});
const inside = (s: CallSession): Inside => s as unknown as Inside;

// The goodbye hang-up armed, then cancelled exactly the way the caller's first sound does: the timer is
// gone, its reason waits for the transcription, and the utterance flush will carry spokeOver.
const cancelledAfterGoodbye = (s: CallSession): void => {
  s.requestSoftHangup('goodbye');
  const p = inside(s);
  if (p.pendingHangupTimer) clearTimeout(p.pendingHangupTimer);
  p.pendingHangupTimer = null;
  p.pendingHangupReason = 'goodbye';
  p.spokeOver = true;
};
const callerSays = (s: CallSession, text: string, spokeOver?: boolean): Promise<void> => {
  stt.text = text;
  return inside(s).handleUtterance(new Float32Array(1600), spokeOver);
};

beforeEach(() => {
  vi.useFakeTimers();
  handleMessageMock.mockClear(); insertMock.mockClear(); endCallMock.mockClear();
});
afterEach(() => {
  endCallSession('CA888', 'test-end');
  vi.useRealTimers();
});

describe('a bare ok after a cancelled goodbye hang-up', () => {
  it('ends the call when the words that cancelled it are only an acknowledgement', async () => {
    const s = build();
    registerCallSession(s);
    cancelledAfterGoodbye(s);
    expect(inside(s).pendingHangupTimer !== null).toBe(false);
    await callerSays(s, 'ok', true);
    expect(handleMessageMock).not.toHaveBeenCalled();
    expect(s.isEnded()).toBe(false);
    expect(inside(s).transcript.some((t) => t.speaker === 'caller' && t.text === 'ok')).toBe(true);
    expect(inside(s).pendingHangupTimer !== null).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.isEnded()).toBe(true);
    expect(endCallMock).toHaveBeenCalledTimes(1);
    expect(endCallMock).toHaveBeenCalledWith('CA888');
  });

  it('keeps the call open when the words are real', async () => {
    const s = build();
    registerCallSession(s);
    cancelledAfterGoodbye(s);
    await callerSays(s, 'actually wait, one more thing', true);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    expect(inside(s).pendingHangupTimer !== null).toBe(false);
    vi.advanceTimersByTime(6000);
    expect(s.isEnded()).toBe(false);
    expect(endCallMock).not.toHaveBeenCalled();
  });

  it('schedules nothing for a later bare ok after those real words', async () => {
    const s = build();
    registerCallSession(s);
    cancelledAfterGoodbye(s);
    await callerSays(s, 'actually wait, one more thing', true);
    // The agent answers with a statement, then goes silent.
    inside(s).transcript.push({ at: new Date().toISOString(), speaker: 'agent', text: 'Sure, go ahead.' });
    await callerSays(s, 'ok');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    expect(inside(s).pendingHangupTimer !== null).toBe(false);
    vi.advanceTimersByTime(6000);
    expect(s.isEnded()).toBe(false);
  });
});
