// On a call, the agent's own words echoed back through a speakerphone, and phantom phrases the speech
// model invents in silence, start nothing; a real request in the same words is still submitted.
const handleMessageMock = vi.hoisted(() => vi.fn(async () => {}));
const stt = vi.hoisted(() => ({ text: '' }));
import { describe, it, expect, vi, beforeEach } from 'vitest';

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

import { CallSession } from '../call-session.js';

type Line = { at: string; speaker: 'caller' | 'agent'; text: string };
type Inside = { transcript: Line[]; handleUtterance(p: Float32Array, spokeOver?: boolean): Promise<void> };
const build = (): Inside => new CallSession({
  callSid: 'CA889', streamSid: 'MZ9', direction: 'inbound',
  fromNumber: '+12025550119', toNumber: '+12025550121', send: () => {},
}) as unknown as Inside;
const agentSaid = (s: Inside, text: string): void => { s.transcript.push({ at: new Date().toISOString(), speaker: 'agent', text }); };
const callerSays = (s: Inside, text: string, spokeOver?: boolean): Promise<void> => {
  stt.text = text;
  return s.handleUtterance(new Float32Array(1600), spokeOver);
};
const line = 'Shall I book the three pm slot for Tuesday?';

beforeEach(() => { handleMessageMock.mockClear(); });

describe("a call drops the agent's own echo", () => {
  it("the agent's own words echoed back over its speech start no turn and stay out of the transcript", async () => {
    const s = build();
    agentSaid(s, line);
    await callerSays(s, 'shall I book the three pm slot for Tuesday', true);
    expect(handleMessageMock).not.toHaveBeenCalled();
    expect(s.transcript.some((t) => t.speaker === 'caller')).toBe(false);
  });

  it('the same words with no agent speech playing are submitted', async () => {
    const s = build();
    agentSaid(s, line);
    await callerSays(s, 'shall I book the three pm slot for Tuesday');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('a caller request sharing most words with the agent line is submitted', async () => {
    const s = build();
    agentSaid(s, line);
    await callerSays(s, 'book the three pm slot please', true);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('a cut-in adding a spoken "don\'t" to the agent line is submitted', async () => {
    const s = build();
    agentSaid(s, 'I will send the email to the whole team now and copy your manager');
    await callerSays(s, "don't send the email to the whole team now and copy your manager", true);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('an agent line spoken before the caller last spoke is not an echo source', async () => {
    const s = build();
    agentSaid(s, line);
    await callerSays(s, 'hello there');
    await callerSays(s, 'shall I book the three pm slot for Tuesday', true);
    expect(handleMessageMock).toHaveBeenCalledTimes(2);
  });

  it('a phantom phrase in silence starts nothing', async () => {
    const s = build();
    await callerSays(s, 'Thanks for watching.');
    expect(handleMessageMock).not.toHaveBeenCalled();
  });
});
