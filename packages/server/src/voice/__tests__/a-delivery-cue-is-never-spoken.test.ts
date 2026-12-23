// By voice a delivery cue is never read aloud, whichever bubble of a reply it opens, in either voice.
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { WsEvent } from '@dojo/shared';

const cloud = { said: [] as string[], descriptions: [] as string[] };

vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../hume-engine.js', () => ({
  isHumeConfigured: () => true,
  HumeStreamSession: class {
    async open(): Promise<void> {}
    push(text: string): void { cloud.said.push(text); }
    flush(): void {}
    setDescription(description: string): void { cloud.descriptions.push(description); }
    async close(): Promise<void> {}
  },
}));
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

import { getDb } from '../../db/connection.js';
import { runMigrations } from '../../db/migrations.js';
import { endTurnContext } from '../../agent/turn-context.js';
import { closeVoiceSession, handleVoiceMessage, pushVoiceFiller } from '../voice-ws.js';
import { emit, heard, spoken, spokenTurn, ws } from './helpers/voice-world.js';

const settle = () => new Promise((r) => setTimeout(r, 20));
const chunk = (messageId: string, content: string, done = false): void =>
  emit({ type: 'chat:chunk', agentId: 'agent-1', messageId, content, done } as WsEvent);

/** One reply in one burst, a bubble per list of stream pieces; `between` runs after each bubble but the last. */
async function reply(voice: 'local' | 'cloud', bubbles: string[][], between?: () => void): Promise<string> {
  await spokenTurn(runMigrations);
  if (voice === 'cloud') {
    const save = getDb().prepare('INSERT INTO config (key, value) VALUES (?, ?)');
    save.run('voice.tts_engine', 'cloud');
    save.run('voice.cloud_voice', 'a-voice');
  }
  // A spoken prompt opens the burst before the reply has a word, so a filler has somewhere to go.
  heard.push('Is the shop open?');
  await handleVoiceMessage(ws as never, Buffer.from(new Float32Array(8000).buffer));
  await handleVoiceMessage(ws as never, JSON.stringify({ type: 'utterance_end' }));
  for (const [i, pieces] of bubbles.entries()) {
    for (const piece of pieces) { chunk(`r${i}`, piece); await settle(); }
    chunk(`r${i}`, '', true);
    await settle();
    if (i < bubbles.length - 1) between?.();
  }
  emit({ type: 'agent:status', agentId: 'agent-1', status: 'idle' } as WsEvent);
  await settle();
  return (voice === 'cloud' ? cloud.said : spoken).join(' ').replace(/\s+/g, ' ').trim();
}

afterEach(() => {
  closeVoiceSession(ws as never);
  endTurnContext('agent-1');
  spoken.length = 0; cloud.said.length = 0; cloud.descriptions.length = 0;
});

describe.each(['local', 'cloud'] as const)('the %s voice', (voice) => {
  it('never says the cue that opens a reply', async () => {
    expect(await reply(voice, [['((deliver: warm)) Let me check that.']])).toBe('Let me check that.');
  });

  it('never says the cue that opens a second bubble, cut over two stream pieces', async () => {
    const said = await reply(voice, [
      ['((deliver: warm)) Let me check that.'],
      ['((deliver: ca', 'lm)) The shop is off.'],
    ]);
    expect(said).toBe('Let me check that. The shop is off.');
    expect(cloud.descriptions).toEqual(voice === 'cloud' ? ['warm', 'calm'] : []);
  });

  it('never says a cue that follows a filler', async () => {
    const said = await reply(voice, [[], ['((deliver: calm)) The shop is off.']], () => {
      expect(pushVoiceFiller('agent-1', 'One moment.')).toBe(true);
    });
    expect(said).not.toContain('deliver');
    expect(said).toContain('The shop is off.');
  });

  it('still says words in brackets that are no cue', async () => {
    const said = await reply(voice, [['Two shops are near.'], ['((the second one)) is shut.']]);
    expect(said).toBe('Two shops are near. ((the second one)) is shut.');
  });
});
