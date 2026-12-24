// The local voice ends every piece in quiet. A piece cut at a comma keeps only a comma's worth of it, so it does
// not sound like the end of a sentence; a sentence keeps all of its own.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { freshDb, setUpVoice } from './helpers/stand-in-voice.js';

vi.mock('../model-manager.js', async (orig) => (await import('./helpers/stand-in-voice.js')).modelManagerMock(await orig()));
vi.mock('node:child_process', async (orig) => (await import('./helpers/stand-in-voice.js')).childProcessMock(await orig()));
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/voice-world.js')).wsMock());
vi.mock('../../db/connection.js', async () => (await import('./helpers/stand-in-voice.js')).dbMock());

import { runMigrations } from '../../db/migrations.js';
import { isPhononLoaded, stopPhonon, synthesizeOnce } from '../tts-service.js';

beforeEach(() => { setUpVoice(); freshDb(runMigrations); });
afterEach(async () => {
  stopPhonon();
  await vi.waitFor(() => expect(isPhononLoaded()).toBe(false));
});

describe('a piece cut at a comma pauses like one', () => {
  it.each([',', ';', ':'])('after "%s" a fifth of a second is left', async (mark) => {
    const text = `I was trailing off${mark}`;
    const { pcm, sampleRate } = await synthesizeOnce(text);
    expect(pcm.length).toBe(text.length + sampleRate / 5);
  });

  it('a sentence keeps its quiet', async () => {
    const text = 'I was trailing off.';
    expect((await synthesizeOnce(text)).pcm.length).toBe(text.length + 24000);
  });
});
