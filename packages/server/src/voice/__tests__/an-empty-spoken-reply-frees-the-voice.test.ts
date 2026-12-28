// A spoken prompt whose reply had nothing to speak frees the voice: the agent's next message on its own is spoken
// and the next prompt finds no reply still wired to cut.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).humeEngineMock());
vi.mock('../tts-service.js', async (orig) => (await import('./helpers/voice-world.js')).ttsMock(await orig()));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/runtime.js', () => ({ preemptAgentForUrgentMessage: () => {} }));
vi.mock('../../gateway/routes/chat.js', () => ({ joinSpokenMessage: () => false, submitUserMessage: async () => ({ ok: true, messageId: 'm2' }) }));
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '' }));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));

import { runMigrations } from '../../db/migrations.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { closeVoiceSession, handleVoiceMessage } from '../voice-ws.js';
import { emit, heard, sent, spoken, spokenTurn, ws } from './helpers/voice-world.js';

const settle = () => new Promise((r) => setTimeout(r, 20));

async function prompt(text: string): Promise<void> {
  heard.push(text);
  await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
  await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_end' }));
}

afterEach(() => { closeVoiceSession(ws as never); endTurnContext('agent-1'); spoken.length = 0; });

describe('an empty spoken reply frees the voice', () => {
  it('speaks a message the agent sends on its own after a reply with nothing to speak', async () => {
    await spokenTurn(runMigrations);
    await prompt('Did anything come in?');
    emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' } as never);
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r2', content: 'A parcel just arrived at the door.', done: false });
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r2', content: '', done: true });
    await settle();
    expect(spoken.join(' ')).toContain('A parcel just arrived at the door.');
  });

  it('the next prompt after a reply with nothing to speak cuts no reply', async () => {
    await spokenTurn(runMigrations);
    await prompt('Did anything come in?');
    emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' } as never);
    await new Promise((r) => setTimeout(r, 300));   // past the double-fire guard on utterance ends
    sent.length = 0;
    await prompt('And the post?');
    expect(sent.filter((m) => m.type === 'voice:tts_end' && m.interrupted)).toEqual([]);
  });

  it('a reply that did speak still ends exactly once', async () => {
    await spokenTurn(runMigrations);
    await prompt('What is on today?');
    sent.length = 0;
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Your morning is clear.', done: true });
    emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' } as never);
    await settle();
    expect(spoken.join(' ')).toContain('Your morning is clear.');
    const own = sent.find((m) => m.type === 'voice:tts_start')?.messageId;
    expect(sent.filter((m) => m.type === 'voice:tts_end' && m.messageId === own)).toHaveLength(1);
  });
});
