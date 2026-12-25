// The wake phrase and the request in one breath: what is sent keeps its capitals, at-signs, dots and other scripts.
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
vi.mock('../voice-settings.js', async (orig) => {
  const real = await orig<typeof import('../voice-settings.js')>();
  return { ...real, loadVoiceSettings: () => ({ ...real.loadVoiceSettings(), wakeWordEnabled: true, wakePhrase: 'hey dojo', sleepPhrase: 'stop listening' }) };
});
const submitted: string[] = [];
vi.mock('../../gateway/routes/chat.js', () => ({
  submitUserMessage: async (_a: string, text: string) => { submitted.push(text); return { ok: true, messageId: 'm1' }; },
}));

const { runMigrations } = await import('../../db/migrations.js');
const { handleVoiceMessage, closeVoiceSession } = await import('../voice-ws.js');
const { heard, spokenTurn, ws } = await import('./helpers/voice-world.js');

async function say(text: string, on = ws): Promise<void> {
  heard.push(text);
  await handleVoiceMessage(on as never, Buffer.from(new Float32Array(8000).buffer));
  await handleVoiceMessage(on as never, JSON.stringify({ type: 'utterance_end' }));
  await new Promise((r) => setTimeout(r, 300));   // past the double-end guard
}

afterEach(() => closeVoiceSession(ws as never));

describe('the wake phrase and the request in one breath', () => {
  it('sends nothing when only the wake call and a mark are heard', async () => {
    await spokenTurn(runMigrations);
    await say('Hey Dojo\u2026');
    expect(submitted).toEqual([]);
  });

  it('sends the request as it was heard', async () => {
    await spokenTurn(runMigrations);
    await say('Hey, Dojo! Email Lee@Example.com about $12.50 for Zoë.');
    expect(submitted).toEqual(['Email Lee@Example.com about $12.50 for Zoë.']);
  });
});
