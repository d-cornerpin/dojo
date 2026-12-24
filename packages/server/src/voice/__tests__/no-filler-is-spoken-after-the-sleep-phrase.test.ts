// The sleep phrase cuts the burst in flight: a filler pushed later in the same turn goes nowhere, and the page
// stays passive.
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

const { runMigrations } = await import('../../db/migrations.js');
const { closeVoiceSession, handleVoiceMessage, pushVoiceFiller } = await import('../voice-ws.js');
const { emit, heard, sent, spokenTurn, ws, openVoice } = await import('./helpers/voice-world.js');

afterEach(() => { closeVoiceSession(ws as never); });

describe('after the sleep phrase', () => {
  it('a filler is not spoken', async () => {
    await spokenTurn(runMigrations);
    closeVoiceSession(ws as never);
    const { getDb } = await import('../../db/connection.js');
    for (const [key, value] of [['wake_word_enabled', 'true'], ['wake_phrase', 'hey dojo'], ['sleep_phrase', 'go to sleep']]) {
      getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run(`voice.${key}`, value);
    }
    await openVoice('agent-1');
    const say = async (text: string): Promise<void> => {
      heard.push(text);
      await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
      await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_end' }));
    };
    await say('hey dojo');
    emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me', done: false });
    await new Promise((r) => setTimeout(r, 300));
    await say('go to sleep');
    expect(sent.filter((m) => m.type === 'voice:state').at(-1)?.state).toBe('passive');
    const frames = sent.length;
    expect(pushVoiceFiller('agent-1', 'On it.')).toBe(false);
    expect(sent).toHaveLength(frames);
  });
});
