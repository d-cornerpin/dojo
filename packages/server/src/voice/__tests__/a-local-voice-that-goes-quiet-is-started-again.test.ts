// A local voice program that owes sound and says nothing is ended: the Mac speaks that sentence, the owner is told, and
// the next one comes from a new program. One that still gives sound, or owes none, is left alone.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { freshDb, saidByMac, setUpVoice, toldOwner } from './helpers/stand-in-voice.js';

const frames = vi.hoisted(() => [] as Array<{ type: string; cardKey?: string; error?: string }>);
vi.mock('hume', () => ({ HumeClient: class {} }));
vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
vi.mock('../../db/connection.js', async () => (await import('./helpers/stand-in-voice.js')).dbMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: frames.push.bind(frames) }));

const { runMigrations } = await import('../../db/migrations.js');
const { synthesizeForTwilio } = await import('../../twilio/tts-bridge.js');
const { stopPhonon } = await import('../tts-service.js');

beforeAll(() => setUpVoice());
beforeEach(() => freshDb(runMigrations));
afterAll(() => stopPhonon());

const onCall = async (text: string): Promise<number | undefined> => (await synthesizeForTwilio(text, { cloudDown: false, agentId: 'a1' }))?.pcm.length;

describe('a local voice that goes quiet', () => {
  it('is left alone while its sound still comes, and while it has nothing to say', async () => {
    expect(await onCall('piece by piece')).toBe(4);
    await new Promise((r) => setTimeout(r, 3000));
    expect(await onCall('Hello.')).toBe(6);
    expect(saidByMac()).toEqual([]);
  });

  it('is ended when it owes sound, whoever else is waiting, and the next sentence starts it again', async () => {
    const quiet = onCall('go quiet');
    const behind = new Promise<number | undefined>((r) => { setTimeout(() => r(onCall('go quiet too')), 1500); });
    expect(await quiet).toBe(3);
    expect(await behind).toBe(3);
    expect(saidByMac().sort()).toEqual(['go quiet', 'go quiet too']);
    expect(toldOwner('localvoice')).toEqual(["The local voice cannot run on this Mac (it stopped answering), so the Mac's own voice speaks for now."]);
    expect(await onCall('Hello.')).toBe(6);
    expect(toldOwner('localvoice')).toEqual([]);
  });
});
