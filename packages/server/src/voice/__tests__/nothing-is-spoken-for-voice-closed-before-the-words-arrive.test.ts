// Voice closed while the spoken words are still being submitted: the reply is not turned into sound.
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
vi.mock('../../gateway/routes/chat.js', () => ({
  submitUserMessage: async () => {
    const { closeVoiceSession } = await import('../voice-ws.js');
    const { ws } = await import('./helpers/voice-world.js');
    closeVoiceSession(ws as never);
    return { ok: true, messageId: 'm1' };
  },
}));

const { runMigrations } = await import('../../db/migrations.js');
const { handleVoiceMessage } = await import('../voice-ws.js');
const { emit, heard, spoken, spokenTurn, ws } = await import('./helpers/voice-world.js');

describe('voice closed before the words arrive', () => {
  it('speaks none of the reply', async () => {
    await spokenTurn(runMigrations);
    heard.push('Add milk to the list.');
    await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
    await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_end' }));
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Done. It is on the list.', done: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(spoken).toEqual([]);
  });
});
