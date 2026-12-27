// On a phone call a bare "ok" or "yeah" said while the agent is silent starts no turn; right after a question,
// with more words, or said over the agent, it is answered.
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
  decodeTwilioFrame: vi.fn(), chunkForTwilio: vi.fn(),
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

beforeEach(() => { handleMessageMock.mockClear(); });

describe('a bare "ok" on a call is not a request', () => {
  it('"yeah" after a statement starts no turn, and the word stays in the call transcript', async () => {
    const s = build();
    agentSaid(s, 'I booked the table for eight.');
    await callerSays(s, 'yeah');
    expect(handleMessageMock).not.toHaveBeenCalled();
    expect(s.transcript.some((t) => t.speaker === 'caller' && t.text === 'yeah')).toBe(true);
  });

  it('"yeah" right after a question is an answer', async () => {
    const s = build();
    agentSaid(s, 'Shall I book it?');
    await callerSays(s, 'yeah');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('"sure" after a question that was not the last sentence is an answer', async () => {
    const s = build();
    agentSaid(s, 'I found a table for eight.');
    agentSaid(s, 'Shall I book it?');
    agentSaid(s, 'It is by the window.');
    await callerSays(s, 'Sure.');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('"yeah" still answers the question when the caller said something else first', async () => {
    const s = build();
    agentSaid(s, 'Shall I book it?');
    await callerSays(s, 'Let me check my calendar.');
    await callerSays(s, 'Yeah.');
    expect(handleMessageMock).toHaveBeenCalledTimes(2);
  });

  it('a question the agent has since followed with a statement is no longer open', async () => {
    const s = build();
    agentSaid(s, 'Shall I book it?');
    await callerSays(s, 'Yes, for eight please.');
    agentSaid(s, 'I booked the table for eight.');
    await callerSays(s, 'Yeah.');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('a "?" inside a web address is not a question', async () => {
    const s = build();
    agentSaid(s, 'The menu is at example.com/menu?day=friday for you.');
    await callerSays(s, 'sure');
    expect(handleMessageMock).not.toHaveBeenCalled();
  });

  it('"yeah do that" is a request', async () => {
    const s = build();
    agentSaid(s, 'I booked the table for eight.');
    await callerSays(s, 'yeah do that');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('"yeah" said over the agent is answered', async () => {
    const s = build();
    agentSaid(s, 'I booked the table for eight.');
    await callerSays(s, 'yeah', true);
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });

  it('a question whose next sentence the caller spoke over still makes "yeah" an answer', async () => {
    const s = build();
    agentSaid(s, 'Shall I book it?');
    agentSaid(s, '(not heard, the caller spoke over it: I can do Friday.)');
    await callerSays(s, 'yeah');
    expect(handleMessageMock).toHaveBeenCalledTimes(1);
  });
});
