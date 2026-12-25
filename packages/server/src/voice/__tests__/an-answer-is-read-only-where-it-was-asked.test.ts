// Two devices with voice on: the answer is read on the one that asked, and a device told to stop listening
// says no more of it.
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
const { emit, heard, openVoice, sent, spoken, spokenTurn, ws } = await import('./helpers/voice-world.js');

const otherFrames: string[] = [];
const other = { send: (s: unknown) => { if (typeof s === 'string') otherFrames.push((JSON.parse(s) as { type: string }).type); }, close: () => {} };

async function say(text: string, on = ws): Promise<void> {
  heard.push(text);
  await handleVoiceMessage(on as never, Buffer.from(new Float32Array(8000).buffer));
  await handleVoiceMessage(on as never, JSON.stringify({ type: 'utterance_end' }));
  await new Promise((r) => setTimeout(r, 300));   // past the double-end guard
}

async function openOther(): Promise<void> {
  const jwt = (await import('jsonwebtoken')).default;
  (await import('../voice-ws.js')).verifyAndOpenVoiceSession(other as never, jwt.sign({ userId: 'u1' }, 'secret'), 'agent-1');
}
const answer = async (content: string): Promise<void> => {
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content, done: true });
  await new Promise((r) => setTimeout(r, 30));
};
const speech = (): number => sent.filter((f) => f.type === 'voice:tts_start').length;

afterEach(() => { closeVoiceSession(ws as never); closeVoiceSession(other as never); });

describe('where an answer is read aloud', () => {
  it('only on the device that asked, even with another awake', async () => {
    await spokenTurn(runMigrations);
    await openOther();
    await say('Hey Dojo.');
    await say('Hey Dojo.', other);
    await say('What time is it?');
    await answer('It is noon. The shop opens at one. Lunch is after. ');
    expect(speech()).toBe(1);
    expect(otherFrames).not.toContain('voice:tts_start');
  });

  it('no more of it after "stop listening"', async () => {
    spoken.length = 0;
    await spokenTurn(runMigrations);
    await openVoice('agent-1');
    await say('Hey Dojo.');
    await say('Tell me a story.');
    await answer('Once upon a time. ');
    await say('Stop listening.');
    await answer('The dragon woke. ');
    expect(spoken.join(' ')).not.toContain('dragon');
  });
});
