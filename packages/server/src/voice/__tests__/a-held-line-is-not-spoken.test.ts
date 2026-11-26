// A line the engine holds as a working note is never spoken: a burst speaking it is cut and the client is told the
// burst ended early; a burst already on a later bubble (the answer) goes on.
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

describe('a held line is not spoken', () => {
  it('the burst is cut and ends with interrupted', async () => {
    await spokenTurn(runMigrations);
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me check the calendar first', done: false });
    sent.length = 0;
    emit({ type: 'chat:workingnote', agentId: 'agent-1', messageId: 'r1', noteId: 'n1', content: 'Let me check the calendar first' } as WsEvent);
    expect(sent).toContainEqual(expect.objectContaining({ type: 'voice:tts_end', agentId: 'agent-1', interrupted: true }));
  });

  it('an earlier line held at turn end does not cut the answer being spoken', async () => {
    await spokenTurn(runMigrations);
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me check.', done: true });
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r2', content: 'Friday is clear all day', done: false });
    sent.length = 0;
    emit({ type: 'chat:workingnote', agentId: 'agent-1', messageId: 'r1', noteId: 'n1', content: 'Let me check.' } as WsEvent);
    expect(sent.filter((m) => m.type === 'voice:tts_end')).toEqual([]);
  });
});
