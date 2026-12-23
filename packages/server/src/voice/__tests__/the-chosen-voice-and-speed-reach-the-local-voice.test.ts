// The saved voice and speed as the local voice gets them on a call: the speed in Phonon's own measure, kept inside
// its reach, and a saved voice that is not on the list speaks as Easton.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { askedOfPhonon, freshDb, save, setUpVoice } from './helpers/stand-in-voice.js';

const frames = vi.hoisted(() => [] as unknown[]);
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
vi.mock('../../db/connection.js', async () => (await import('./helpers/stand-in-voice.js')).dbMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: frames.push.bind(frames) }));

const { runMigrations } = await import('../../db/migrations.js');
const { synthesizeForTwilio } = await import('../../twilio/tts-bridge.js');
const { stopPhonon } = await import('../tts-service.js');
const { VOICES, DEFAULT_VOICE } = await import('../voices.js');

beforeAll(() => setUpVoice());
beforeEach(() => freshDb(runMigrations));
afterAll(() => stopPhonon());

const askedWith = async (saved: Record<string, string>): Promise<{ voice: string; pace: number }> => {
  for (const [key, value] of Object.entries(saved)) save(key, value);
  await synthesizeForTwilio('Hello.', { cloudDown: false, agentId: 'a1' });
  return askedOfPhonon().at(-1)!;
};

describe('the chosen voice and speed on a call', () => {
  it.each([[1, 0], [1.4, -0.5], [0.85, 0.3], [0.5, 0.4], [2, -0.6]])('speed %s is pace %s', async (speed, pace) => {
    expect((await askedWith({ 'voice.playback_speed': String(speed) })).pace).toBeCloseTo(pace, 5);
  });

  it('the saved voice speaks; no saved voice, or one that is not on the list, is Easton', async () => {
    const maeve = VOICES.find((v) => v.name === 'Maeve')!.id;
    expect((await askedWith({ 'voice.preferred_voice': maeve })).voice).toBe(maeve);
    expect((await askedWith({ 'voice.preferred_voice': 'zz_nobody' })).voice).toBe(DEFAULT_VOICE);
    freshDb(runMigrations);
    expect((await askedWith({})).voice).toBe(DEFAULT_VOICE);
    expect(VOICES.find((v) => v.id === DEFAULT_VOICE)!.name).toBe('Easton');
  });
});
