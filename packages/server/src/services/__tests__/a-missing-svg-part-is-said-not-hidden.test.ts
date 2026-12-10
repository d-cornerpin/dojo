// When an SVG was asked and only the preview came back, the preview is kept and the agent is told no SVG was made;
// a part that is not a usable file is not saved and is named.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../agent/effects/fs.js', async () => await import('node:fs'));

import { runMigrations } from '../../db/migrations.js';
import { generateImage } from '../image-generation.js';
import { readImageAsk } from '../image-inputs.js';
import { PNG, SEED_PICTURE_MODELS, scriptFetch, googleAnswer } from './scripted-picture-provider.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); mockDb.current.exec(SEED_PICTURE_MODELS); });
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

describe('a missing svg part is said, not hidden', () => {
  it('keeps the preview and says no SVG was made', async () => {
    scriptFetch(() => googleAnswer([{ mimeType: 'image/svg+xml', bytes: Buffer.from('not svg at all') }, { mimeType: 'image/png', bytes: PNG }]));
    const read = readImageAsk({ format: 'svg' });
    const r = await generateImage({ agentId: 'a1', modelId: 'm-g', prompt: 'a fox logo', ask: read.ok ? read.ask : undefined });
    expect(r.ok && r.files.map((f) => f.mimeType)).toEqual(['image/png']);
    expect(r.ok && r.notes).toEqual([
      'One returned part (image/svg+xml) was not a usable file and was not saved.',
      'You asked for an SVG, but only the PNG preview came back, so no SVG file was made.',
    ]);
  });
});
