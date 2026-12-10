// An upscale may leave description out; every other ask still needs one.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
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
  getEffectiveImageGenModel: () => ({ modelId: 'm-g', providerId: 'p', apiModelId: 'x', source: 'configured' }),
}));
vi.mock('../../../turn-context.js', () => ({ turnContext: () => undefined }));
// The handler is called directly, outside a gate-authorized call, so the facade is backed by the real fs.
vi.mock('../../../effects/fs.js', async () => await import('node:fs'));

import { mediaHandlers } from '../media.js';
import { fixture, jpeg } from '../../../../services/__tests__/scripted-picture-provider.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(`
    INSERT INTO agents (id, name, model_id, status) VALUES ('a1', 'Helper', NULL, 'idle');
    INSERT INTO providers (id, name, type, base_url, auth_type, behaves_like) VALUES
      ('g', 'Google (images)', 'openai-compatible', 'https://generativelanguage.googleapis.com', 'api_key', 'gemini-api');
    INSERT INTO models (id, provider_id, name, api_model_id, capabilities) VALUES
      ('m-g', 'g', 'Nano Banana 3', 'gemini-nano-banana-3', '["image_generation"]');
  `);
  createJob.mockClear();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); mockDb.current = null; });

const ask = (args: Record<string, unknown>) =>
  mediaHandlers.image_create({ agentId: 'a1', name: 'image_create', args, callId: 'c', toolCall: {} as never });

describe('an upscale needs no description', () => {
  it('an upscale with no description starts a job; a picture from nothing is still refused', async () => {
    expect((await ask({ task: 'upscale', size: '4K', inputs: [fixture('big.jpg', jpeg(2048, 2048))] })).isError).toBe(false);
    expect(createJob).toHaveBeenCalledTimes(1);
    expect(await ask({ aspect_ratio: '1:1' })).toEqual({ content: 'Error: description is required', isError: true });
    expect(createJob).toHaveBeenCalledTimes(1);
  });
});
