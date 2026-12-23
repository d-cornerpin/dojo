// A Mac that spoke with Kokoro: its saved voice becomes the nearest new one, the owner is told once, imported files
// stay, and Kokoro's folder goes only when Phonon is whole. A second start changes nothing.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { freshDb, phononDir, putPhononOnDisk, save, savedVoice, toldOwner } from './helpers/stand-in-voice.js';

const frames = vi.hoisted(() => [] as unknown[]);
vi.mock('../../db/connection.js', async () => (await import('./helpers/stand-in-voice.js')).dbMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: frames.push.bind(frames) }));

const { runMigrations } = await import('../../db/migrations.js');
const { moveFromKokoro } = await import('../from-kokoro.js');
const { VOICES } = await import('../voices.js');

const voiceRoot = path.dirname(phononDir);
const kokoro = path.join(voiceRoot, 'kokoro');
const nameOf = (id: string | undefined): string | undefined => VOICES.find((v) => v.id === id)?.name;

beforeEach(() => {
  freshDb(runMigrations);
  fs.rmSync(voiceRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(kokoro, 'onnx-community'), { recursive: true });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('a Mac with the old voice', () => {
  it.each([['am_puck', 'Easton'], ['af_bella', 'Zoey'], ['bm_george', 'Alfie'], ['bf_emma', 'Maeve']])('%s becomes %s', async (old, now) => {
    putPhononOnDisk();
    save('voice.preferred_voice', old);
    await moveFromKokoro();
    expect(nameOf(savedVoice())).toBe(now);
  });

  it('an imported voice becomes the nearest one, its file stays, and the owner reads both names', async () => {
    putPhononOnDisk();
    const file = path.join(voiceRoot, 'custom', 'af_mine.bin');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    fs.writeFileSync(file.replace('.bin', '.json'), JSON.stringify({ name: 'My Voice' }));
    save('voice.preferred_voice', 'af_mine');
    await moveFromKokoro();
    expect(nameOf(savedVoice())).toBe('Zoey');
    expect(fs.existsSync(file)).toBe(true);
    expect(toldOwner('newvoice')).toEqual(['Your agents have a new, better local voice. My Voice became Zoey; pick another in Settings, Voice. Your own voice My Voice does not work with it; the file is kept.']);
  });

  it('keeps the old folder until the new voice is whole, and tells him once over several starts', async () => {
    save('voice.preferred_voice', 'am_puck');
    vi.stubGlobal('fetch', async () => { throw new Error('offline'); });
    await expect(moveFromKokoro()).rejects.toThrow('offline');
    expect(fs.existsSync(kokoro)).toBe(true);
    const told = toldOwner('newvoice');
    expect(told).toEqual(['Your agents have a new, better local voice. Puck became Easton; pick another in Settings, Voice.']);

    putPhononOnDisk();
    await moveFromKokoro();
    expect(fs.existsSync(kokoro)).toBe(false);
    save('voice.preferred_voice', VOICES.at(-1)!.id);
    await moveFromKokoro();
    expect(savedVoice()).toBe(VOICES.at(-1)!.id);
    expect(toldOwner('newvoice')).toEqual(told);
  });

  it('a Mac that never downloaded the old voice downloads and hears nothing', async () => {
    fs.rmSync(path.join(kokoro, 'onnx-community'), { recursive: true });
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    await moveFromKokoro();
    expect(fetched).not.toHaveBeenCalled();
    expect(toldOwner('newvoice')).toEqual([]);
    expect(fs.existsSync(kokoro)).toBe(false);
  });
});
