// The OpenRouter connection gets the same body as before for a plain ask, and every returned picture is kept.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { runMigrations } from '../../db/migrations.js';
import { generateImage } from '../image-generation.js';
import { readImageAsk } from '../image-inputs.js';
import { PNG, SEED_PICTURE_MODELS, scriptFetch, json } from './scripted-picture-provider.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); mockDb.current.exec(SEED_PICTURE_MODELS); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

const png = `data:image/png;base64,${PNG.toString('base64')}`;
const make = (args: Record<string, unknown>) => {
  const read = readImageAsk(args);
  if (!read.ok) throw new Error(read.error);
  return generateImage({ agentId: 'a1', modelId: 'm-or', prompt: 'a cat', ask: read.ask });
};

describe('openrouter gets the old body and keeps every picture', () => {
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
