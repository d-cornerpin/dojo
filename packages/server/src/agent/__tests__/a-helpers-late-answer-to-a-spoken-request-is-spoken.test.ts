// A helper's answer that the Dojo passes on for a spoken request is read aloud on the voice session that is still
// open, with its "Dojo:" label; a request typed on the dashboard is not read aloud.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }), preemptAgentForUrgentMessage: () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../../voice/hume-engine.js', async () => (await import('../../voice/__tests__/helpers/voice-world.js')).humeEngineMock());
vi.mock('../../voice/tts-service.js', async (orig) => (await import('../../voice/__tests__/helpers/voice-world.js')).ttsMock(await orig()));
vi.mock('../../voice/stt-service.js', async () => (await import('../../voice/__tests__/helpers/voice-world.js')).sttMock());
vi.mock('../../voice/smart-turn.js', async () => (await import('../../voice/__tests__/helpers/voice-world.js')).smartTurnMock());
vi.mock('../../voice/custom-voices.js', () => ({ checkCustomVoiceUsable: () => ({ ok: true }) }));
vi.mock('../../gateway/ws.js', async () => (await import('../../voice/__tests__/helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../gateway/routes/chat.js', () => ({ submitUserMessage: vi.fn() }));

import { closeVoiceSession } from '../../voice/voice-ws.js';
import { openVoice, spoken, ws } from '../../voice/__tests__/helpers/voice-world.js';
import { AGENT } from '../v2/__tests__/helpers/reply-sender.js';
import { agentStaysSilent, delegatedTextRequest, helperAnswers } from './helpers/text-relay.js';

async function relayedWhileListening(channel: string): Promise<string> {
  delegatedTextRequest({ channel });
  vi.useRealTimers();
  await openVoice(AGENT);
  await helperAnswers('The venue is free on the 14th.');
  await agentStaysSilent();
  await new Promise((r) => setTimeout(r, 50));
  return spoken.join(' ');
}
beforeEach(() => { spoken.length = 0; });
afterEach(() => closeVoiceSession(ws as never));

describe("a helper's late answer to a spoken request is spoken", () => {
  it('a spoken request: the relayed answer is read aloud', async () => {
    const said = await relayedWhileListening('voice');
    expect(said).toContain('Dojo:');
    expect(said).toContain('The venue is free on the 14th.');
  });

  it('a typed request: nothing is read aloud', async () => {
    expect(await relayedWhileListening('dashboard')).toBe('');
  });
});
