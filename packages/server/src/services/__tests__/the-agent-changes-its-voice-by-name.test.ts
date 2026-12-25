// "Use Maeve" sets that voice; a wrong name lists every on-device voice by group, so "a British voice" can be met;
// a speed the on-device voice cannot reach is saved for the cloud voice and the reach is said.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { freshDb, save, savedVoice } from '../../voice/__tests__/helpers/stand-in-voice.js';

const cloud = vi.hoisted(() => ({ down: false }));
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../../voice/hume-engine.js', async (orig) => ({
  ...(await orig<object>()),
  isHumeConfigured: () => cloud.down,
  listHumeVoices: async () => { throw new Error('no answer'); },
}));
vi.mock('../../db/connection.js', async () => (await import('../../voice/__tests__/helpers/stand-in-voice.js')).dbMock());

const { runMigrations } = await import('../../db/migrations.js');
const { setVoice } = await import('../agent-controls.js');
const { voiceRouter } = await import('../../voice/voice-routes.js');
const { VOICES } = await import('../../voice/voices.js');

beforeEach(() => { cloud.down = false; freshDb(runMigrations); });

describe('the agent changes its voice', () => {
  it('sets a voice by its name, in any case', async () => {
    expect(await setVoice({ voice: 'maeve' })).toMatchObject({ ok: true });
    expect(savedVoice()).toBe(VOICES.find((v) => v.name === 'Maeve')!.id);
  });

  it('answers a wrong name with every voice by group, and changes nothing', async () => {
    save('voice.preferred_voice', VOICES[0].id);
    const { ok, message } = await setVoice({ voice: 'British' });
    expect(ok).toBe(false);
    for (const v of VOICES) expect(message).toContain(v.name);
    expect(message).toContain('UK women: Maeve, Freya');
    expect(savedVoice()).toBe(VOICES[0].id);
  });

  it('says how far the on-device voice reaches when the wish is beyond it', async () => {
    expect((await setVoice({ speed: 2 })).message).toContain('only reaches 0.85x to 1.42x');
    expect((await setVoice({ speed: 1.2 })).message).not.toContain('reaches');
  });

  it('a speed out of range leaves the voice as it was', async () => {
    save('voice.preferred_voice', VOICES[0].id);
    expect(await setVoice({ voice: 'maeve', speed: 3 })).toMatchObject({ ok: false });
    expect(savedVoice()).toBe(VOICES[0].id);
  });

  it('says the cloud library could not be read, not that it was checked', async () => {
    cloud.down = true;
    const { message } = await setVoice({ voice: 'British' });
    expect(message).toContain('the Hume cloud library could not be read');
    expect(message).not.toContain('was checked');
  });

  it('Settings is offered the same 42 voices in five groups', async () => {
    const { data } = await (await voiceRouter.request('/voices')).json() as { data: { voices: Array<{ id: string; name: string; group: string }>; defaultVoice: string } };
    const count = (group: string): number => data.voices.filter((v) => v.group === group).length;
    expect(['US women', 'US men', 'UK women', 'UK men', 'Characters'].map(count)).toEqual([8, 7, 8, 7, 12]);
    expect(new Set(data.voices.map((v) => v.id)).size).toBe(42);
    expect(data.voices.find((v) => v.id === data.defaultVoice)?.name).toBe('Easton');
  });
});
