// An image ask the chosen model cannot do on its connection is answered at once, before any job or provider call,
// with what it can do and, when true, that a direct Google connection can do it.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../../../db/migrations.js';

const mockDb: { current: Database.Database | null } = { current: null };
const pick = vi.hoisted(() => ({ modelId: 'm-or' }));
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
  getEffectiveImageGenModel: () => ({ modelId: pick.modelId, providerId: 'p', apiModelId: 'x', source: 'configured' }),
}));
vi.mock('../../../turn-context.js', () => ({ turnContext: () => undefined }));
// The handler is called directly, outside a gate-authorized call, so the facade is backed by the real fs.
vi.mock('../../../effects/fs.js', async () => await import('node:fs'));

import { mediaHandlers } from '../media.js';
import { fixture, jpeg } from '../../../../services/__tests__/scripted-picture-provider.js';

const fetchSpy = vi.fn();
beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(`
    INSERT INTO agents (id, name, model_id, status) VALUES ('a1', 'Helper', NULL, 'idle');
    INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like) VALUES
      ('or', 'OpenRouter', 'openai-compatible', 'https://openrouter.ai/api', 'api_key', NULL),
      ('g', 'Google (images)', 'openai-compatible', 'https://generativelanguage.googleapis.com', 'api_key', 'gemini-api');
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities) VALUES
      ('m-or', 'or', 'Nano Banana 3', 'google/gemini-nano-banana-3', '["image_generation"]'),
      ('m-g', 'g', 'Nano Banana 3', 'gemini-nano-banana-3', '["image_generation"]'),
      ('m-other', 'or', 'Some Painter', 'acme/painter-1', '["image_generation"]');
  `);
  createJob.mockClear();
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

const ask = (modelId: string, args: Record<string, unknown>) => {
  pick.modelId = modelId;
  return mediaHandlers.image_create({ agentId: 'a1', name: 'image_create', args: { description: 'a logo', ...args }, callId: 'c', toolCall: {} as never });
};

describe('an ask the model cannot do is refused at once with what it can', () => {
  it('an SVG ask on the OpenRouter connection names SVG, says what is known to work, and points at Google', async () => {
    const r = await ask('m-or', { format: 'svg' });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('Through this connection the Dojo only knows how to ask Nano Banana 3 for a picture from a description; '
      + 'it does not know whether the model can do SVG files, so the call was not sent.');
    expect(r.content).toContain('The same model through a Google (images) connection can do all of it');
    expect(r.content).toContain('Nothing was started or charged.');
    expect(r.content).not.toContain('PNG');
    expect(createJob).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('the same ask on the Google connection starts a job', async () => {
    const r = await ask('m-g', { format: 'svg', transparent: true });
    expect(r.isError).toBe(false);
    expect(createJob).toHaveBeenCalledTimes(1);
  });

  it('an unknown model asking for 4K is refused as not known, without the Google line', async () => {
    const r = await ask('m-other', { size: '4K' });
    expect(r.isError).toBe(true);
    expect(r.content).toContain('ask Some Painter for a picture from a description; it does not know whether the model can do size 4K, so the call was not sent.');
    expect(r.content).not.toContain('Google');
    expect(createJob).not.toHaveBeenCalled();
  });

  it('an ask that contradicts itself gets its one sentence, whatever the model', async () => {
    const r = await ask('m-g', { format: 'jpeg', transparent: true });
    expect(r).toEqual({ content: 'A see-through background needs png or svg, not jpeg.', isError: true });
  });

  it('an 8K upscale of a picture smaller than 2K is refused with the way there', async () => {
    const r = await ask('m-g', { task: 'upscale', size: '8K', inputs: [fixture('bike.jpg', jpeg(1344, 756))] });
    expect(r).toEqual({ isError: true, content: 'An 8K upscale needs a picture of at least 2K (about 4 megapixels, such as 2048x2048), and this one is 1344x756. Upscale it to 2K first, then upscale that file to 8K.' });
    expect((await ask('m-g', { task: 'upscale', size: '8K', inputs: [fixture('big.jpg', jpeg(2048, 2048))] })).isError).toBe(false);
    expect(createJob).toHaveBeenCalledTimes(1);
  });

  it('an 8K upscale of several pictures is refused before any call: one picture per call', async () => {
    const big = [fixture('a.jpg', jpeg(2048, 2048)), fixture('b.jpg', jpeg(2048, 2048))];
    const r = await ask('m-g', { task: 'upscale', size: '8K', inputs: big });
    expect(r).toEqual({ isError: true, content: 'An 8K upscale takes one picture per call: call image_create once for each picture.' });
    expect((await ask('m-g', { task: 'upscale', size: '4K', inputs: big })).isError).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(createJob).toHaveBeenCalledTimes(1);
  });

  it('a size in pixels starts on Google, is refused on OpenRouter, and must be in range without a shape', async () => {
    expect((await ask('m-g', { size: '1200x800' })).isError).toBe(false);
    expect((await ask('m-or', { size: '1200x800' })).content).toContain('can do size 1200x800, so the call was not sent.');
    expect((await ask('m-g', { size: '1321x96' })).content).toBe('A size in pixels takes 512 to 2048 on each side, such as 1200x800. For a shape outside that, leave size out and pass the nearest aspect_ratio.');
    expect((await ask('m-g', { size: '1200x800', aspect_ratio: '16:9' })).content).toBe('A size in pixels sets the shape itself: leave aspect_ratio out.');
    expect(createJob).toHaveBeenCalledTimes(1);
  });

  it('a plain ask, as every earlier call was, still starts a job on any model', async () => {
    expect((await ask('m-other', { aspect_ratio: '16:9' })).isError).toBe(false);
    expect((await ask('no-such-row', {})).isError).toBe(false);
    expect(createJob).toHaveBeenCalledTimes(2);
  });
});
