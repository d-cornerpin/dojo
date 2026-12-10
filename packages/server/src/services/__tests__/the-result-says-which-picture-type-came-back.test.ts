// The picture is saved as the type the model really sent, and an agent that asked for another type is told so.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { runMigrations } from '../../db/migrations.js';
import { generateImage } from '../image-generation.js';
import { readImageAsk } from '../image-inputs.js';
import { jpeg, SEED_PICTURE_MODELS, scriptFetch, googleAnswer, lastBody } from './scripted-picture-provider.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); mockDb.current.exec(SEED_PICTURE_MODELS); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

const make = (args: Record<string, unknown>) => {
  const read = readImageAsk(args);
  if (!read.ok) throw new Error(read.error);
  return generateImage({ agentId: 'a1', modelId: 'm-g', prompt: 'a red bicycle', ask: read.ask });
};

describe('the result says which picture type came back', () => {
  it('a png ask answered with a JPEG is saved as .jpg and the agent is told why', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/jpeg', bytes: jpeg(1024, 1024) }]));
    const r = await make({ format: 'png' });
    expect(lastBody(sent).generationConfig.imageConfig).toEqual({ aspectRatio: '1:1' });
    expect(r.ok && r.files.map((f) => [f.mimeType, f.filePath.slice(-4)])).toEqual([['image/jpeg', '.jpg']]);
    expect(r.ok && r.notes).toEqual([expect.stringContaining('You asked for png, and the model sent image/jpeg')]);
  });

  it('no type asked, no note', async () => {
    scriptFetch(() => googleAnswer([{ mimeType: 'image/jpeg', bytes: jpeg(1024, 1024) }]));
    const r = await make({});
    expect(r.ok && r.notes).toEqual([]);
  });
});
