// While Phonon is not on disk, or cannot run on this Mac, a call speaks with macOS's own voice and the owner is told
// why once, not per sentence. The card goes when Phonon speaks. A preview gives the reason instead.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { askedOfPhonon, breakVoice, freshDb, putPhononOnDisk, saidByMac, setUpVoice, toldOwner } from './helpers/stand-in-voice.js';

const frames = vi.hoisted(() => [] as Array<{ type: string; cardKey?: string; error?: string }>);
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
vi.mock('../../db/connection.js', async () => (await import('./helpers/stand-in-voice.js')).dbMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: frames.push.bind(frames) }));

const { runMigrations } = await import('../../db/migrations.js');
const { synthesizeForTwilio } = await import('../../twilio/tts-bridge.js');
const { voiceRouter } = await import('../voice-routes.js');
const { stopPhonon, isPhononLoaded } = await import('../tts-service.js');

const onCall = (text: string) => synthesizeForTwilio(text, { cloudDown: false, agentId: 'a1' });
const cards = (): number => frames.filter((f) => f.type === 'chat:error' && f.error !== '').length;
const preview = async (): Promise<{ status: number; error?: string }> => {
  const res = await voiceRouter.request('/preview', { method: 'POST', body: JSON.stringify({ text: 'hi' }) });
  return { status: res.status, error: res.status === 200 ? undefined : ((await res.json()) as { error: string }).error };
};

let failDownload: (why: Error) => void;
beforeEach(() => {
  freshDb(runMigrations);
  frames.length = 0;
  vi.stubGlobal('fetch', () => new Promise((_res, rej) => { failDownload = rej; }));
});
afterEach(async () => {
  stopPhonon();
  failDownload?.(new Error('offline'));
  await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
  vi.unstubAllGlobals();
});

describe('a call while the local voice is missing', () => {
  it('speaks with the Mac while Phonon downloads, tells the owner once, and moves over when it is there', async () => {
    setUpVoice(false);
    expect((await onCall('First.'))?.pcm.length).toBe(3);
    expect((await onCall('Second.'))?.pcm.length).toBe(3);
    expect(saidByMac()).toEqual(['First.', 'Second.']);
    expect(toldOwner('localvoice')).toEqual(["The new voice is still downloading, so the Mac's own voice speaks for now."]);
    expect(cards()).toBe(1);
    expect(await preview()).toEqual({ status: 500, error: 'The new voice is still downloading' });

    await vi.waitFor(() => expect(failDownload).toBeTypeOf('function'));
    failDownload(new Error('offline'));
    await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
    await onCall('Third.');
    expect(toldOwner('localvoice')).toEqual(["The new voice could not be downloaded (offline), so the Mac's own voice speaks for now."]);

    failDownload(new Error('offline'));
    await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
    putPhononOnDisk();
    await onCall('Fourth.');
    expect(askedOfPhonon().map((r) => r.text)).toEqual(['Fourth.']);
    expect(toldOwner('localvoice')).toEqual([]);
  });

  it('speaks with the Mac when Phonon cannot run here, and says why', async () => {
    setUpVoice();
    breakVoice(true);
    await onCall('First.');
    await onCall('Second.');
    expect(saidByMac()).toEqual(['First.', 'Second.']);
    expect(toldOwner('localvoice')).toEqual(["The local voice cannot run on this Mac (Error: no such instruction), so the Mac's own voice speaks for now."]);
    expect(cards()).toBe(1);
    breakVoice(false);
    await onCall('Third.');
    expect(toldOwner('localvoice')).toEqual([]);
    expect(await preview()).toEqual({ status: 200, error: undefined });
  });
});
