// The caller's sounds are transcribed side by side: when a dropped sound re-arms the goodbye hang-up while an
// earlier sound's real words are still being transcribed, those words still keep the call open.
const handleMessageMock = vi.hoisted(() => vi.fn(async () => {}));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Each transcription answers with the next queued promise, so a test can hold one open.
const stt = vi.hoisted(() => ({ next: [] as Array<Promise<{ text: string }>> }));
vi.mock('../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: () => stt.next.shift(),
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

vi.mock('../client.js', () => ({ endCall: vi.fn(async () => ({ ok: true })) }));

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
vi.mock('../../work/ask-title.js', () => ({ insertInboundMessageIfAbsent: vi.fn() }));
vi.mock('../../agent/v2/outbound.js', () => ({
  recordAtDoor: vi.fn(), recordedId: vi.fn(), recordHeld: vi.fn(),
}));
vi.mock('../../agent/access/read.js', () => ({ mayUseChannel: vi.fn() }));

import { CallSession, registerCallSession, endCallSession } from '../call-session.js';

type Inside = {
  pendingHangupTimer: ReturnType<typeof setTimeout> | null;
  pendingHangupReason: string | null;
  handleUtterance(p: Float32Array, spokeOver?: boolean): Promise<void>;
};
const inside = (s: CallSession): Inside => s as unknown as Inside;

// Goodbye, then sound A cancels the hang-up and its words stay in transcription; a dropped sound B re-arms it.
const reArmedWhileAIsTranscribed = async (): Promise<{ s: CallSession; a: Promise<void>; answerA: (text: string) => void }> => {
  const s = new CallSession({
    callSid: 'CA889', streamSid: 'MZ9', direction: 'inbound',
    fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
  });
  registerCallSession(s);
  s.requestSoftHangup('goodbye');
  const p = inside(s);
  if (p.pendingHangupTimer) clearTimeout(p.pendingHangupTimer);
  p.pendingHangupTimer = null;
  let answerA: (text: string) => void = () => {};
  stt.next.push(new Promise((resolve) => { answerA = (text) => resolve({ text }); }));
  const a = p.handleUtterance(new Float32Array(1600), true);
  await vi.waitFor(() => expect(stt.next).toHaveLength(0)); // A's transcription has begun
  stt.next.push(Promise.resolve({ text: '' }));
  await p.handleUtterance(new Float32Array(1600), true);
  expect(p.pendingHangupTimer !== null).toBe(true);
  return { s, a, answerA };
};

beforeEach(() => {
  vi.useFakeTimers();
  handleMessageMock.mockClear();
  stt.next = [];
});
afterEach(() => {
  endCallSession('CA889', 'test-end');
  vi.useRealTimers();
});

describe('real words that arrive after a dropped sound re-armed the goodbye hang-up', () => {
  it('keep the call open and reach the agent', async () => {
    const { s, a, answerA } = await reArmedWhileAIsTranscribed();
    answerA('wait, one more thing');
    await a;
    await vi.advanceTimersByTimeAsync(7000);
    expect(s.isEnded()).toBe(false);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('leave the re-armed hang-up to end the call when no real words come', async () => {
    const { s, a, answerA } = await reArmedWhileAIsTranscribed();
    answerA('');
    await a;
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.isEnded()).toBe(true);
    expect(handleMessageMock).not.toHaveBeenCalled();
  });
});
