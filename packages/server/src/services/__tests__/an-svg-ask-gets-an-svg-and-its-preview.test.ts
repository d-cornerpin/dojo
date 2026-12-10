// An SVG ask on the Google connection saves the SVG and its PNG preview, each under its own true type, taken by its
// own label whatever the order, past the tool steps that carry no file.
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
import { PNG, SVG, TOOL_STEPS, SEED_PICTURE_MODELS, scriptFetch, googleAnswer, lastBody } from './scripted-picture-provider.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); mockDb.current.exec(SEED_PICTURE_MODELS); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

const make = (args: Record<string, unknown>) => {
  const read = readImageAsk(args);
  if (!read.ok) throw new Error(read.error);
  return generateImage({ agentId: 'a1', modelId: 'm-g', prompt: 'a fox logo', ask: read.ask });
};

describe('an svg ask gets an svg and its preview', () => {
  it('saves two files, .svg and .png, with their true types', async () => {
    scriptFetch(() => googleAnswer([...TOOL_STEPS, ...TOOL_STEPS, { mimeType: 'image/svg+xml', bytes: SVG }, { mimeType: 'image/png', bytes: PNG },
      'A layered vector of the toolbar: 14 named groups and one editable caption.']));
    const r = await make({ format: 'svg' });
    expect(r.ok && r.files.map((f) => [f.mimeType, f.filePath.slice(-4)])).toEqual([['image/svg+xml', '.svg'], ['image/png', '.png']]);
    expect(r.ok && fs.readFileSync(r.files[0].filePath)).toEqual(SVG);
    expect(r.ok && r.notes).toEqual(['The model said: A layered vector of the toolbar: 14 named groups and one editable caption.']);
  });

  it('the preview first works the same, and an SVG that loads web fonts says so', async () => {
    const fonts = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><style>@import url('https://fonts.example.com/css2?family=Sans');</style></svg>`);
    scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }, ...TOOL_STEPS, { mimeType: 'image/svg+xml', bytes: fonts }]));
    const r = await make({ format: 'svg', transparent: true });
    expect(r.ok && r.files.map((f) => f.mimeType)).toEqual(['image/png', 'image/svg+xml']);
    expect(r.ok && fs.readFileSync(r.files[1].filePath)).toEqual(fonts);
    expect(r.ok && r.notes.join(' ')).toContain('The SVG refers to web fonts or files online');
  });

  it('an SVG asked at 4K is made at 2K, and the agent is told', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/svg+xml', bytes: SVG }, { mimeType: 'image/png', bytes: PNG }]));
    const r = await make({ format: 'svg', size: '4K' });
    expect(lastBody(sent).generationConfig.imageConfig).toMatchObject({ imageSize: '2K', task: 'SVG_LAYERING' });
    expect(r.ok && r.notes).toEqual(['SVG is made at 2K at most, so it was made at 2K.']);
  });
});
