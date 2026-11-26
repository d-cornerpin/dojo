// A reply still being spoken when the next prompt starts a new burst is released with one end signal marked
// interrupted, as a barge-in releases it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { WsEvent } from '@dojo/shared';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).humeEngineMock());
vi.mock('../tts-service.js', async (orig) => (await import('./helpers/voice-world.js')).ttsMock(await orig()));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../custom-voices.js', () => ({ checkCustomVoiceUsable: () => ({ ok: true }) }));
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/runtime.js', () => ({ preemptAgentForUrgentMessage: () => {} }));
vi.mock('../../gateway/routes/chat.js', () => ({ submitUserMessage: async () => ({ ok: true, messageId: 'm2' }) }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '' }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));

import { runMigrations } from '../../db/migrations.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { closeVoiceSession, handleVoiceMessage } from '../voice-ws.js';
import { emit, heard, sent, spokenTurn, ws } from './helpers/voice-world.js';

afterEach(() => { closeVoiceSession(ws as never); endTurnContext('agent-1'); });

describe('a reply cut by the next prompt is released', () => {
  it('the burst in flight ends once, marked interrupted, when the next prompt starts its own', async () => {
    await spokenTurn(runMigrations);
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Your Friday is clear, and on Saturday', done: false });
    sent.length = 0;
    heard.push('And what about tomorrow?');
    await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
    await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_end' }));
    expect(sent.filter((m) => m.type === 'voice:tts_end')).toEqual([expect.objectContaining({ agentId: 'agent-1', interrupted: true })]);
  });
});
