// The spoken-delivery row is written with the first sound that goes out, never for a reply cut before it.

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../stt-service.js', async () => (await import('./helpers/voice-world.js')).sttMock());
vi.mock('../smart-turn.js', async () => (await import('./helpers/voice-world.js')).smartTurnMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getJwtSecret: () => 'secret' }));
vi.mock('../../db/connection.js', async () => (await import('./helpers/voice-world.js')).dbMock());
vi.mock('../hume-engine.js', async () => (await import('./helpers/voice-world.js')).cloudEngineMock());
const rows = vi.hoisted(() => vi.fn((_row: object) => ({})));
const engine = vi.hoisted(() => ({ cloud: false }));
vi.mock('../voice-settings.js', async (orig) => {
  const real = await orig<{ loadVoiceSettings: () => object }>();
  return { ...real, loadVoiceSettings: () => ({ ...real.loadVoiceSettings(), ttsEngine: engine.cloud ? 'cloud' : 'local' }) };
});
vi.mock('../../agent/v2/outbound.js', () => ({ recordAtDoor: rows, recordedId: () => '', recordHeld: () => ({}) }));
// A local voice that makes its sound only when the test lets it.
const voice = vi.hoisted(() => ({ asked: 0, sound: Promise.resolve() as Promise<void> }));
vi.mock('../tts-service.js', async (orig) => ({
  ...(await orig<object>()), loadPhonon: async () => ({}),
  async* synthesizeClauseStream(queue: AsyncIterable<string>) {
    for await (const text of queue) { voice.asked += 1; await voice.sound; yield { text, pcm: new Float32Array(4), sampleRate: 24000 }; }
  },
}));

const { runMigrations } = await import('../../db/migrations.js');
const { closeVoiceSession } = await import('../voice-ws.js');
const { cloud, emit, spokenTurn, ws } = await import('./helpers/voice-world.js');
const { openTurnContext, endTurnContext, turnContext, turnStamp } = await import('../../agent/turn-context.js');

afterEach(() => { closeVoiceSession(ws as never); rows.mockClear(); voice.asked = 0; voice.sound = Promise.resolve(); engine.cloud = false; cloud.connect = Promise.resolve(); cloud.pushed = []; rows.mockReset(); });

const say = (): void => { emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: 'Let me see. ', done: false });
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId: 'r1', content: '', done: true }); };

describe('the spoken-delivery row', () => {
  it('is not written for a reply cut before any sound', async () => {
    await spokenTurn(runMigrations);
    let made = (): void => {};
    voice.sound = new Promise<void>((resolve) => { made = resolve; });
    say();
    await vi.waitFor(() => expect(voice.asked).toBe(1));
    closeVoiceSession(ws as never);
    made();
    await new Promise((r) => setTimeout(r, 20));
    expect(rows).not.toHaveBeenCalled();
  });

  it('carries the turn that wrote the words, though the next one is open when they sound', async () => {
    for (const cloudVoice of [false, true]) {
      engine.cloud = cloudVoice;
      await spokenTurn(runMigrations);
      turnContext('agent-1')!.turnNumber = 1;
      const stamped: Array<number | null> = [];
      rows.mockImplementation(() => { stamped.push(turnStamp('agent-1').turnNumber); return {}; });
      let made = (): void => {};
      const later = new Promise<void>((resolve) => { made = resolve; });
      if (cloudVoice) cloud.connect = later; else voice.sound = later;
      say();
      endTurnContext('agent-1');
      openTurnContext('agent-1').turnNumber = 2;
      made();
      if (cloudVoice) {
        await vi.waitFor(() => expect(cloud.pushed).toHaveLength(1));
        cloud.sound?.(Buffer.from('wav'));
      }
      await vi.waitFor(() => expect(stamped).toEqual([1]));
      closeVoiceSession(ws as never);
      endTurnContext('agent-1');
    }
  });

  it('is written once the sound goes out', async () => {
    await spokenTurn(runMigrations);
    say();
    await vi.waitFor(() => expect(rows).toHaveBeenCalledTimes(1));
    expect(rows).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'delivered', tool: 'speech-out' }));
  });
});
