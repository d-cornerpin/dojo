// One sentence that cannot be transcribed or submitted: the owner is told in words, and voice stays on.
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '', recordHeld: () => ({}) }));
vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).humeEngineMock());
vi.mock('../tts-service.js', async (orig) => (await import('./helpers/voice-world.js')).ttsMock(await orig()));
vi.mock('../../gateway/routes/chat.js', () => ({ submitUserMessage: async () => ({ ok: false, error: 'Agent is terminated' }) }));

const { runMigrations } = await import('../../db/migrations.js');
const { closeVoiceSession, handleVoiceMessage } = await import('../voice-ws.js');
const { heard, sent, spokenTurn, ws } = await import('./helpers/voice-world.js');

afterEach(() => { closeVoiceSession(ws as never); });

describe('a sentence voice cannot handle', () => {
  it('is named to the owner, and the page goes back to listening', async () => {
    await spokenTurn(runMigrations);
    heard.push('Add milk to the list.');
    await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
    await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_end' }));
    expect(sent.find((m) => m.type === 'voice:notice')?.message).toBe('Your message could not be sent: Agent is terminated');
    expect(sent.filter((m) => m.type === 'voice:state').at(-1)?.state).toBe('listening');
    expect(sent.some((m) => m.state === 'error')).toBe(false);
  });
});
