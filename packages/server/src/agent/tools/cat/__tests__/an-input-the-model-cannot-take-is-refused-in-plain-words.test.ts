// A file or link image_create cannot work from is refused in plain words, naming it, before any job starts.
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMigrations } from '../../../../db/migrations.js';

const mockDb: { current: Database.Database | null } = { current: null };
const createJob = vi.hoisted(() => vi.fn(() => 'job-1'));

vi.mock('../../../../db/connection.js', () => ({
  getDb: () => { if (!mockDb.current) throw new Error('test DB not initialized'); return mockDb.current; },
  closeDb: vi.fn(),
}));
vi.mock('../../util.js', async (orig) => ({ ...(await orig()), auditLog: vi.fn() }));
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../../services/generation-jobs.js', () => ({
  createGenerationJob: createJob, setRunning: () => false, setSucceeded: vi.fn(), setFailed: vi.fn(), setCancelled: vi.fn(),
  enqueueAudioOrMusicJob: vi.fn(),
}));
vi.mock('../../../../services/image-gen-model.js', () => ({
  getEffectiveImageGenModel: () => ({ modelId: 'm-g', providerId: 'g', apiModelId: 'gemini-nano-banana-3', source: 'configured' }),
}));
vi.mock('../../../turn-context.js', () => ({ turnContext: () => undefined }));
// The handler is called directly, outside a gate-authorized call, so the facade is backed by the real fs.
vi.mock('../../../effects/fs.js', async () => {
  const real = await import('node:fs');
  return { existsSync: real.existsSync, statSync: real.statSync };
});

import { mediaHandlers } from '../media.js';

const dir = path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'dojo-image-inputs');
const file = (name: string): string => path.join(dir, name);

beforeAll(() => {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['song.mp3', 'bundle.zip', 'photo.png']) fs.writeFileSync(file(name), 'x');
  fs.mkdirSync(file('folder.png'), { recursive: true });
});
beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(`
    INSERT INTO agents (id, name, model_id, status) VALUES ('a1', 'Helper', NULL, 'idle');
    INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like)
      VALUES ('g', 'Google (images)', 'openai-compatible', 'https://generativelanguage.googleapis.com', 'api_key', 'gemini-api');
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities) VALUES ('m-g', 'g', 'Nano Banana 3', 'gemini-nano-banana-3', '["image_generation"]');
  `);
  createJob.mockClear();
});
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

const ask = (args: Record<string, unknown>) =>
  mediaHandlers.image_create({ agentId: 'a1', name: 'image_create', args: { description: 'a poster', ...args }, callId: 'c', toolCall: {} as never });

describe('an input the model cannot take is refused in plain words', () => {
  it.each([
    [{ inputs: file('photo.png') }, 'inputs must be a list of file paths, like ["/Users/you/Pictures/a.png"].'],
    [{ inputs: [file('missing.png')] }, `No file at ${file('missing.png')}.`],
    [{ inputs: [file('folder.png')] }, `No file at ${file('folder.png')}.`],
    [{ inputs: [file('song.mp3')] }, 'song.mp3 is a sound file, and the image model does not take sound. For the words in it, use transcribe_audio.'],
    [{ inputs: [file('bundle.zip')] }, 'bundle.zip is not a picture or video. The image model takes PNG, JPEG, WEBP, HEIC and HEIF pictures and MP4, MOV, MPEG, WEBM, WMV, 3GP and FLV videos. Convert it first (for a picture, sips can) and pass the new file.'],
    [{ youtube_link: 'https://vimeo.com/12345' }, 'youtube_link takes a YouTube link only. Save other videos to a file and pass its path in inputs.'],
    [{ inputs: [file('photo.png')], mask: file('bundle.zip') }, 'bundle.zip is not a picture or video. The image model takes PNG, JPEG, WEBP, HEIC and HEIF pictures and MP4, MOV, MPEG, WEBM, WMV, 3GP and FLV videos. Convert it first (for a picture, sips can) and pass the new file.'],
  ])('%j is refused with its sentence and starts no job', async (args, sentence) => {
    expect(await ask(args)).toEqual({ content: sentence, isError: true });
    expect(createJob).not.toHaveBeenCalled();
  });

  it('a picture and a YouTube link it can take start a job', async () => {
    const r = await ask({ inputs: [file('photo.png')], youtube_link: 'https://youtu.be/abc' });
    expect(r.isError).toBe(false);
    expect(createJob).toHaveBeenCalledTimes(1);
  });
});
