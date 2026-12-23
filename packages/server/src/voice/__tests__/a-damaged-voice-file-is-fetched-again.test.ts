// A damaged voice file: the Mac speaks, the owner is told once, and that one file is fetched again. A text the
// voice refuses is no fault of the file: nobody is told and no file goes.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { damageVoice, freshDb, saidByMac, setUpVoice, toldOwner } from './helpers/stand-in-voice.js';

const frames = vi.hoisted(() => [] as Array<{ type: string; cardKey?: string; error?: string }>);
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
vi.mock('../../db/connection.js', async () => (await import('./helpers/stand-in-voice.js')).dbMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: frames.push.bind(frames) }));

const { runMigrations } = await import('../../db/migrations.js');
const { synthesizeForTwilio } = await import('../../twilio/tts-bridge.js');
const { stopPhonon, isPhononLoaded } = await import('../tts-service.js');
const { DEFAULT_VOICE } = await import('../voices.js');

let answer: (res: Response) => void;
const fetched: string[] = [];
beforeEach(() => {
  freshDb(runMigrations);
  setUpVoice();
  frames.length = 0;
  fetched.length = 0;
  vi.stubGlobal('fetch', (url: string) => { fetched.push(url); return new Promise((res) => { answer = res; }); });
});
afterEach(async () => {
  stopPhonon();
  await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
  vi.unstubAllGlobals();
});

const onCall = async (text: string): Promise<number | undefined> => (await synthesizeForTwilio(text, { cloudDown: false, agentId: 'a1' }))?.pcm.length;

describe('a damaged voice file', () => {
  it('is told once and fetched again, and then the voice speaks', async () => {
    damageVoice(DEFAULT_VOICE);
    expect(await onCall('First.')).toBe(3);
    expect(await onCall('Second.')).toBe(3);
    expect(saidByMac()).toEqual(['First.', 'Second.']);
    expect(toldOwner('localvoice')).toEqual(["The file of the chosen voice was damaged and is being fetched again, so the Mac's own voice speaks for now."]);
    expect(frames.filter((f) => f.type === 'chat:error')).toHaveLength(1);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain(`${DEFAULT_VOICE}.safetensors`);

    answer(new Response('whole'));
    await vi.waitFor(async () => expect(await onCall('Third.')).toBe(6));
    expect(toldOwner('localvoice')).toEqual([]);
  });

  it('is not suspected when a text is refused', async () => {
    expect(await onCall('refused')).toBe(3);
    expect(toldOwner('localvoice')).toEqual([]);
    expect(fetched).toEqual([]);
  });
});
