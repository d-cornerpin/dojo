// Every picture call the provider charged for is on the Costs page at its token price (picture tokens at the picture
// rate, words and thinking at the text rate), also one that made no picture; a megapixel-priced model is charged for
// every picture it returned; a stopped call records nothing.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = vi.hoisted(() => ({ current: null as Database.Database | null }));
const pick = vi.hoisted(() => ({ modelId: 'm-g', providerId: 'g' }));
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
  setSucceeded: () => jobs.ended('succeeded'), setFailed: () => { jobs.ended('failed'); return true; }, setCancelled: () => jobs.ended('cancelled'),
}));
vi.mock('../../../../services/image-gen-model.js', () => ({ getEffectiveImageGenModel: () => ({ ...pick, source: 'configured' }) }));
vi.mock('../../../../services/media-delivery.js', () => ({ deliverMedia: vi.fn(), iMessageAddressOf: () => null }));
vi.mock('../../../wake-with-notice.js', () => ({
  tellAgentAndWake: vi.fn(async () => undefined), isFailureWokenTurn: () => false, requesterReachSentence: async () => '', noteJobStartedIn: vi.fn(),
}));

import { runMigrations } from '../../../../db/migrations.js';
import { stoppedAgents } from '../../../shared-state.js';
import { tellAgentAndWake } from '../../../wake-with-notice.js';
import { mediaHandlers } from '../media.js';
import { PNG, SVG, TOOL_STEPS, SEED_PICTURE_MODELS, scriptFetch, json, googleAnswer } from '../../../../services/__tests__/scripted-picture-provider.js';

beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.exec(SEED_PICTURE_MODELS);
  jobs.ended.mockClear();
  vi.mocked(tellAgentAndWake).mockClear();
});
afterEach(() => { vi.unstubAllGlobals(); stoppedAgents.clear(); mockDb.current?.close(); });

async function askAndWait(modelId: string, providerId: string, args: Record<string, unknown> = {}): Promise<string> {
  Object.assign(pick, { modelId, providerId });
  await mediaHandlers.image_create({ agentId: 'a1', name: 'image_create', args: { description: 'a fox', ...args }, callId: 'c', toolCall: {} as never });
  await vi.waitFor(() => expect(jobs.ended).toHaveBeenCalled());
  return jobs.ended.mock.calls[0][0] as string;
}
const costs = () => mockDb.current!.prepare('SELECT input_tokens, output_tokens, cost_usd FROM cost_records').all() as
  Array<{ input_tokens: number; output_tokens: number; cost_usd: number }>;

describe('a picture call is charged from its token counts even when nothing came', () => {
  it('a 1K picture: 1,120 picture tokens at $30 and 322 thinking tokens at $7.50 per million', async () => {
    scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }],
      { promptTokenCount: 300, candidatesTokenCount: 1120, thoughtsTokenCount: 322, candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1120 }] }));
    expect(await askAndWait('m-g', 'g')).toBe('succeeded');
    expect(costs()).toEqual([{ input_tokens: 300, output_tokens: 1442, cost_usd: expect.closeTo(0.036465, 8) }]);
  });

  it('an SVG with no picture tokens listed is all text: about $0.34, not $1.36', async () => {
    scriptFetch(() => googleAnswer([...TOOL_STEPS, { mimeType: 'image/svg+xml', bytes: SVG }, { mimeType: 'image/png', bytes: PNG }],
      { promptTokenCount: 1187, candidatesTokenCount: 30241, thoughtsTokenCount: 14868 }));
    expect(await askAndWait('m-g', 'g', { format: 'svg' })).toBe('succeeded');
    expect(costs()).toEqual([{ input_tokens: 1187, output_tokens: 45109, cost_usd: expect.closeTo(0.3400980, 7) }]);
  });

  it('a refusal that spent tokens is charged, and the agent is told why', async () => {
    scriptFetch(() => googleAnswer([], { promptTokenCount: 300, candidatesTokenCount: 0, thoughtsTokenCount: 200 }, 'IMAGE_SAFETY'));
    expect(await askAndWait('m-g', 'g')).toBe('failed');
    expect(costs()).toEqual([{ input_tokens: 300, output_tokens: 200, cost_usd: expect.closeTo(0.00195, 8) }]);
    expect(vi.mocked(tellAgentAndWake).mock.calls[0][0].brief).toContain('Google made no picture (its reason: IMAGE_SAFETY).');
  });

  it('a megapixel-priced model is charged for every picture it returned', async () => {
    mockDb.current!.exec(`UPDATE models SET pricing_unit = 'megapixel', cost_per_unit = 1000000 WHERE id = 'm-or'`);
    const png = `data:image/png;base64,${PNG.toString('base64')}`;
    scriptFetch(() => json({ choices: [{ message: { images: [{ image_url: { url: png } }, { image_url: { url: png } }] } }] }));
    expect(await askAndWait('m-or', 'or')).toBe('succeeded');
    expect(costs()[0].cost_usd).toBeCloseTo(2, 8);   // two 1x1 pictures at $1,000,000 per megapixel
  });

  it('a stopped call records nothing', async () => {
    const sent = scriptFetch(() => googleAnswer([{ mimeType: 'image/png', bytes: PNG }]));
    stoppedAgents.add('a1');
    expect(await askAndWait('m-g', 'g')).toBe('cancelled');
    expect(sent).toEqual([]);
    expect(costs()).toEqual([]);
  });
});
