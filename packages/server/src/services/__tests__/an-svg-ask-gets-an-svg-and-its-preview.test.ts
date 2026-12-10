// An SVG ask on the Google connection saves the SVG and its PNG preview, each under its own true type.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { runMigrations } from '../../db/migrations.js';
import { generateImage } from '../image-generation.js';
import { readImageAsk } from '../image-inputs.js';
import { PNG, SVG, SEED_PICTURE_MODELS, scriptFetch, googleAnswer, lastBody } from './scripted-picture-provider.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); mockDb.current.exec(SEED_PICTURE_MODELS); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

const make = (args: Record<string, unknown>) => {
  const read = readImageAsk(args);
  if (!read.ok) throw new Error(read.error);
  return generateImage({ agentId: 'a1', modelId: 'm-g', prompt: 'a fox logo', ask: read.ask });
};

describe('an svg ask gets an svg and its preview', () => {
  it('saves two files, .svg and .png, with their true types', async () => {
    scriptFetch(() => googleAnswer([{ mimeType: 'image/svg+xml', bytes: SVG }, { mimeType: 'image/png', bytes: PNG }]));
    const r = await make({ format: 'svg' });
    expect(r.ok && r.files.map((f) => [f.mimeType, f.filePath.slice(-4)])).toEqual([['image/svg+xml', '.svg'], ['image/png', '.png']]);
    expect(r.ok && fs.readFileSync(r.files[0].filePath)).toEqual(SVG);
    expect(r.ok && r.notes).toEqual([]);
  });

  it('an SVG asked at 4K is made at 2K, and the agent is told', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/svg+xml', bytes: SVG }, { mimeType: 'image/png', bytes: PNG }]));
    const r = await make({ format: 'svg', size: '4K' });
    expect(lastBody(sent).generationConfig.imageConfig).toMatchObject({ imageSize: '2K', task: 'SVG_LAYERING' });
    expect(r.ok && r.notes).toEqual(['SVG is made at 2K at most, so it was made at 2K.']);
  });
});
