// The OpenRouter connection gets input pictures as image parts and a size; a plain ask sends the same body as
// before, and every returned picture is kept.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { runMigrations } from '../../db/migrations.js';
import { generateImage } from '../image-generation.js';
import { readImageAsk } from '../image-inputs.js';
import { PNG, SEED_PICTURE_MODELS, fixture, scriptFetch, json } from './scripted-picture-provider.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); mockDb.current.exec(SEED_PICTURE_MODELS); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

const png = `data:image/png;base64,${PNG.toString('base64')}`;
const make = (args: Record<string, unknown>) => {
  const read = readImageAsk(args);
  if (!read.ok) throw new Error(read.error);
  return generateImage({ agentId: 'a1', modelId: 'm-or', prompt: 'a cat', ask: read.ask });
};

describe('openrouter gets input pictures and a size', () => {
  it('sends the pictures as image parts and the size in image_config', async () => {
    const sent = scriptFetch(() => json({ choices: [{ message: { images: [{ image_url: { url: png } }] } }] }));
    await make({ inputs: [fixture('cat.png')], size: '2K' });
    expect(sent[0].url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(sent[0].body).toEqual({
      model: 'google/gemini-nano-banana-3',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'a cat' }, { type: 'image_url', image_url: { url: png } }] }],
      modalities: ['image'],
      image_config: { image_size: '2K' },
    });
  });

  it('a plain ask sends the old body, and every returned picture is kept', async () => {
    const sent = scriptFetch(() => json({ choices: [{ message: { images: [{ image_url: { url: png } }, { image_url: { url: png } }] } }] }));
    const r = await make({});
    expect(sent[0].body).toEqual({
      model: 'google/gemini-nano-banana-3',
      messages: [{ role: 'user', content: 'a cat\n\nAspect ratio: 1:1' }],
      modalities: ['image'],
      image_config: { aspect_ratio: '1:1' },
    });
    expect(r.ok && r.files).toHaveLength(2);
  });
});
