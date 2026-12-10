// A picture made through an OpenRouter-style connection is recorded at the cost the provider's answer states
// (`usage.cost`), which bills picture output above the catalog's one output price; without it, at the token price.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
const jobs = vi.hoisted(() => ({ ended: vi.fn() }));

vi.mock('../../../../db/connection.js', () => ({ getDb: () => mockDb.current, closeDb: vi.fn() }));
vi.mock('../../../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../../effects/fs.js', async () => await import('node:fs'));
vi.mock('../../util.js', async (orig) => ({ ...(await orig()), auditLog: vi.fn() }));
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: vi.fn() }));
vi.mock('../../../turn-context.js', () => ({ turnContext: () => undefined }));
vi.mock('../../../../work/ask-settlement.js', () => ({ settleAskOnJobEnded: vi.fn() }));
vi.mock('../../../../services/generation-jobs.js', () => ({
  createGenerationJob: () => 'job-1', setRunning: () => true, enqueueAudioOrMusicJob: vi.fn(),
  setSucceeded: () => jobs.ended('succeeded'), setFailed: () => jobs.ended('failed'), setCancelled: () => jobs.ended('cancelled'),
}));
vi.mock('../../../../services/image-gen-model.js', () => ({ getEffectiveImageGenModel: () => ({ modelId: 'm-or', providerId: 'or', source: 'configured' }) }));
vi.mock('../../../../services/media-delivery.js', () => ({ deliverMedia: vi.fn(), iMessageAddressOf: () => null }));
vi.mock('../../../wake-with-notice.js', () => ({
  tellAgentAndWake: vi.fn(async () => undefined), isFailureWokenTurn: () => false, requesterReachSentence: async () => '', noteJobStartedIn: vi.fn(),
}));

import { runMigrations } from '../../../../db/migrations.js';
import { mediaHandlers } from '../media.js';
import { PNG, SEED_PICTURE_MODELS, scriptFetch, json } from '../../../../services/__tests__/scripted-picture-provider.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(SEED_PICTURE_MODELS);
  // The catalog's one output price for this model is its text rate.
  mockDb.current.exec(`UPDATE models SET input_cost_per_m = 1.5, output_cost_per_m = 7.5 WHERE id = 'm-or'`);
  jobs.ended.mockClear();
});
afterEach(() => { vi.unstubAllGlobals(); mockDb.current?.close(); });

async function makeOne(usage: Record<string, unknown>): Promise<Array<{ input_tokens: number; output_tokens: number; cost_usd: number }>> {
  const png = `data:image/png;base64,${PNG.toString('base64')}`;
  scriptFetch(() => json({ choices: [{ message: { images: [{ image_url: { url: png } }] } }], usage }));
  await mediaHandlers.image_create({ agentId: 'a1', name: 'image_create', args: { description: 'a fox' }, callId: 'c', toolCall: {} as never });
  await vi.waitFor(() => expect(jobs.ended).toHaveBeenCalledWith('succeeded'));
  return mockDb.current!.prepare('SELECT input_tokens, output_tokens, cost_usd FROM cost_records').all() as never;
}

describe('an OpenRouter picture is charged what OpenRouter billed', () => {
  it('records the answer\'s own usage.cost, not 1,408 tokens at the text rate', async () => {
    expect(await makeOne({ prompt_tokens: 81, completion_tokens: 1408, cost: 0.036 }))
      .toEqual([{ input_tokens: 81, output_tokens: 1408, cost_usd: expect.closeTo(0.036, 8) }]);
  });

  it('without usage.cost, computes from the token counts as before', async () => {
    expect(await makeOne({ prompt_tokens: 81, completion_tokens: 1408 }))
      .toEqual([{ input_tokens: 81, output_tokens: 1408, cost_usd: expect.closeTo(0.0106815, 8) }]);
  });

  it.each([-0.5, '0.036'])('ignores a billed figure of %j and computes from the token counts', async (cost) => {
    expect(await makeOne({ prompt_tokens: 81, completion_tokens: 1408, cost }))
      .toEqual([{ input_tokens: 81, output_tokens: 1408, cost_usd: expect.closeTo(0.0106815, 8) }]);
  });
});
