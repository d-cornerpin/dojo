// A reply spoken to its end was before the owner, as if he had read it; one cut short stays new.

import { afterEach, expect, it, vi } from 'vitest';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: () => ({}), recordedId: () => '', recordHeld: () => ({}) }));
const voice = vi.hoisted(() => ({ sounds: 0, second: Promise.resolve() as Promise<void> }));
vi.mock('../tts-service.js', async (orig) => ({
  ...(await orig<object>()), loadPhonon: async () => ({}),
  async* synthesizeClauseStream(queue: AsyncIterable<string>) {
    for await (const text of queue) { if (voice.sounds++ > 0) await voice.second; yield { text, pcm: new Float32Array(4), sampleRate: 24000 }; }
  },
}));

const { runMigrations } = await import('../../db/migrations.js');
const { getDb } = await import('../../db/connection.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { closeVoiceSession, pushVoiceFiller, speakLateAnswer } = await import('../voice-ws.js');
const { emit, sent, spokenTurn, ws } = await import('./helpers/voice-world.js');

afterEach(() => { closeVoiceSession(ws as never); voice.sounds = 0; voice.second = Promise.resolve(); sent.length = 0; });

const row = () => getDb().prepare("SELECT seen_at AS seen, created_at AS at FROM messages WHERE id = 'r1'").get() as { seen: number | null; at: number };
async function say(): Promise<void> {
  await spokenTurn(runMigrations);
  insertMessage({ id: 'r1', agentId: 'agent-1', role: 'assistant', content: 'The train is booked. Seat twelve.' });
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'The train is booked. Seat twelve. ', done: false });
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: '', done: true });
  emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' });
  await vi.waitFor(() => expect(voice.sounds).toBeGreaterThan(1));
}

it('a reply heard to its end is seen at its own time', async () => {
  await say();
  await vi.waitFor(() => expect(row().seen).toBe(row().at));
});

it('a reply cut short is still new', async () => {
  let go = (): void => {};
  voice.second = new Promise((r) => { go = r; });
  await say();
  closeVoiceSession(ws as never);
  go();
  await new Promise((r) => setTimeout(r, 30));
  expect(row().seen).toBeNull();
});

it.each(['```\nnpm run build\n```', 'Run this:\n```\nnpm run build\n```', '👍'])('a closing bubble whose words are not all sound is still new after a spoken filler: %s', async (content) => {
  await spokenTurn(runMigrations);
  insertMessage({ id: 'r1', agentId: 'agent-1', role: 'assistant', content });
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r0', content: 'Let me look. ', done: true });
  pushVoiceFiller('agent-1', 'One moment.');
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content, done: true });
  emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' });
  await vi.waitFor(() => expect(sent.some((f) => f.type === 'voice:state' && f.state === 'listening')).toBe(true));
  expect(voice.sounds).toBeGreaterThan(0);
  expect(row().seen).toBeNull();
});

it('a late answer read aloud whole is seen at its own time', async () => {
  await spokenTurn(runMigrations);
  insertMessage({ id: 'r1', agentId: 'agent-1', role: 'assistant', content: 'The shop opens at nine.' });
  speakLateAnswer('agent-1', 'The shop opens at nine.', 'm1', 'r1');
  await vi.waitFor(() => expect(row().seen).toBe(row().at));
});
