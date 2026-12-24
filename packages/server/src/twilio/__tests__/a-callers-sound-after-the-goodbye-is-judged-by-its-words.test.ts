// After the agent's goodbye, the caller's first sound through the call audio cancels the hang-up, and the words that
// sound turns out to be decide: real words keep the call open, a phantom phrase or no words end it after all.
const handleMessageMock = vi.hoisted(() => vi.fn(async () => {}));
const insertMock = vi.hoisted(() => vi.fn());
const endCallMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const stt = vi.hoisted(() => ({ text: '' }));
vi.mock('../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../voice/stt-service.js', () => ({
  ensureSttReady: async () => {},
  transcribeBuffer: async () => ({ text: stt.text }),
  DEFAULT_STT_MODEL_KEY: 'moonshine-base',
  parseSttModelKey: (key: string) => ({ kind: key.startsWith('moonshine') ? 'moonshine' : 'whisper', size: 'base' }),
}));

vi.mock('../../logger.js', () => {
  const noop = (): void => {};
  return {
    createLogger: () => ({ debug: noop, info: noop, warn: noop, error: noop }),
    setLogBroadcast: noop, readLogEntries: () => [],
  };
});

vi.mock('../../db/connection.js', () => ({
  getDb: () => ({ prepare: vi.fn(() => ({ run: vi.fn(), all: () => [] })) }),
  closeDb: vi.fn(),
  getDbPath: () => '',
}));

vi.mock('../../config/platform.js', () => ({
  getPrimaryAgentId: () => 'primary',
  getOwnerName: () => 'the owner',
  getPrimaryAgentName: () => 'the agent',
}));

vi.mock('../auth.js', () => ({
  getTwilioConfig: () => ({ voiceMaxMinutesPerCall: 1 }),
}));

vi.mock('../client.js', () => ({ endCall: endCallMock }));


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

const loud = Buffer.alloc(160, 0x00).toString('base64');   // mu-law 0x00 is a full-scale sample
const quiet = Buffer.alloc(160, 0xff).toString('base64');  // mu-law 0xff is silence

const callAfterGoodbye = (): CallSession => {
  const s = new CallSession({
    callSid: 'CA888', streamSid: 'MZ8', direction: 'outbound',
    fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
  });
  registerCallSession(s);
  s.start();
  s.requestSoftHangup('goodbye');
  return s;
};
const silence = async (s: CallSession): Promise<void> => {
  for (let i = 0; i < 35; i++) await s.frame(quiet);
};
// A sound must last 200 ms to count as speech: 10 frames of it.
const speak = async (s: CallSession): Promise<void> => {
  for (let i = 0; i < 10; i++) await s.frame(loud);
};
// The caller makes one sound; its transcription is `text`.
const callerSounds = async (s: CallSession, text: string): Promise<void> => {
  stt.text = text;
  await speak(s);
  await silence(s);
};

beforeEach(() => {
  vi.useFakeTimers();
  handleMessageMock.mockClear(); insertMock.mockClear(); endCallMock.mockClear();
});
afterEach(() => {
  endCallSession('CA888', 'test-end');
  vi.useRealTimers();
});

describe("a caller's sound after the goodbye", () => {
  it('cancels the hang-up at once, and a phantom phrase lets the call end after all', async () => {
    const s = callAfterGoodbye();
    await vi.advanceTimersByTimeAsync(5000);
    stt.text = 'Thanks for watching.';
    await speak(s);
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.isEnded()).toBe(false);
    await silence(s);
    expect(s.isEnded()).toBe(false);
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.isEnded()).toBe(true);
    expect(endCallMock).toHaveBeenCalledTimes(1);
    expect(endCallMock).toHaveBeenCalledWith('CA888');
    expect(handleMessageMock).not.toHaveBeenCalled();
  });

  it('keeps the call open when its words are real', async () => {
    const s = callAfterGoodbye();
    await vi.advanceTimersByTimeAsync(1000);
    await callerSounds(s, 'actually wait, one more thing');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(s.isEnded()).toBe(false);
    expect(endCallMock).not.toHaveBeenCalled();
  });

  it('ends the call after a click that said nothing', async () => {
    const s = callAfterGoodbye();
    await vi.advanceTimersByTimeAsync(1000);
    await callerSounds(s, '');
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.isEnded()).toBe(true);
    expect(endCallMock).toHaveBeenCalledTimes(1);
  });
});
