// A helper's answer that the Dojo passes on for a spoken request is read aloud on the voice session that is still
// open, with its "Dojo:" label; a request typed on the dashboard is not read aloud.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { WsEvent } from '@dojo/shared';

const bus = vi.hoisted(() => new Set<(e: unknown) => void>());
const spoken = vi.hoisted(() => [] as string[]);
vi.mock('../../db/connection.js', async () => (await import('../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../services/imessage-bridge.js', async (orig) => (await import('../v2/__tests__/helpers/reply-sender.js')).bridgeMock(await orig()));
vi.mock('../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => {} }), preemptAgentForUrgentMessage: () => {} }));
vi.mock('../access/engine-route.js', () => ({ engineMayRouteTo: () => true, engineRouteRefusalReason: () => 'no grant' }));
vi.mock('../../gateway/ws.js', () => ({
  broadcast: (e: unknown) => { for (const h of [...bus]) h(e); },
  onBroadcast: (h: (e: unknown) => void) => { bus.add(h); return () => { bus.delete(h); }; }, stampPersistedRow: (e: unknown) => e,
}));
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array(8), queueEmbedding: () => {} }));
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../../voice/hume-engine.js', () => ({ isHumeConfigured: () => false, HumeStreamSession: class {} }));
vi.mock('../../voice/tts-service.js', async (orig) => ({
  ...(await orig<typeof import('../../voice/tts-service.js')>()), loadKokoro: async () => ({}), isKokoroLoaded: () => true,
  async* synthesizeClauseStream(queue: AsyncIterable<string>) { for await (const c of queue) { spoken.push(c); yield { text: c, pcm: new Float32Array(4), sampleRate: 24000 }; } },
}));
vi.mock('../../voice/stt-service.js', () => ({ transcribeBuffer: async () => ({ text: '', durationMs: 1 }), ensureSttReady: async () => {}, DEFAULT_STT_MODEL_KEY: 'moonshine-base',
  parseSttModelKey: () => ({ kind: 'moonshine' }), pcmFloatToWav: () => Buffer.from('wav') }));
vi.mock('../../voice/smart-turn.js', () => ({ predictTurnComplete: async () => null, TURN_COMPLETE_THRESHOLD: 0.5, warmUpSmartTurn: async () => {} }));
vi.mock('../../voice/custom-voices.js', () => ({ checkCustomVoiceUsable: () => ({ ok: true }) }));
vi.mock('../../gateway/routes/chat.js', () => ({ submitUserMessage: vi.fn() }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getJwtSecret: () => 'secret' }));

import jwt from 'jsonwebtoken';
import { verifyAndOpenVoiceSession, closeVoiceSession } from '../../voice/voice-ws.js';
import { AGENT } from '../v2/__tests__/helpers/reply-sender.js';
import { agentStaysSilent, delegatedTextRequest, helperAnswers } from './helpers/text-relay.js';

const ws = { send: () => {}, close: () => {} };
async function relayedWhileListening(channel: string): Promise<string> {
  delegatedTextRequest({ channel });
  vi.useRealTimers();
  verifyAndOpenVoiceSession(ws as never, `/voice?token=${jwt.sign({ userId: 'u1' }, 'secret')}&agentId=${AGENT}`);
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
