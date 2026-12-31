// Two videos asked for in the same moment are judged one after the other: the first one's charge stands before the second is checked.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../../db/connection.js', async () => (await import('../../../v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../../../services/video-gen-model.js', () => ({ getEffectiveVideoGenModel: () => ({ modelId: 'model', providerId: 'prov', apiModelId: 'api/video' }) }));
vi.mock('../../../../services/video-job-poller.js', () => ({ enqueueVideoJob: async () => undefined, countActiveVideoJobs: () => 1 }));

import { runMigrations } from '../../../../db/migrations.js';
import { invalidateDailySpendCache } from '../../../../costs/spend.js';
import { mediaHandlers } from '../media.js';
import { freshReplyDb, testDb, AGENT } from '../../../v2/__tests__/helpers/reply-sender.js';

const realFetch = globalThis.fetch;
let asked = 0;

beforeEach(() => {
  asked = 0;
  freshReplyDb(runMigrations);
  const db = testDb();
  db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('prov', 'Test', 'openai-compatible', 'https://example.test/api', 'api_key')").run();
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, pricing_unit, cost_per_unit) VALUES ('model', 'prov', 'Video', 'api/video', '[\"video_generation\"]', 1, 'second', 0.125)").run();
  db.prepare("INSERT INTO cost_records (id, agent_id, model_id, provider_id, input_tokens, output_tokens, cost_usd, created_at) VALUES ('before', ?, 'm', 'p', 0, 0, 24, datetime('now'))").run(AGENT);
  invalidateDailySpendCache();
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ id: `prov-job-${++asked}` }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof globalThis.fetch;
});

afterEach(() => { globalThis.fetch = realFetch; });

const video = () => mediaHandlers.video_create({
  agentId: AGENT, name: 'video_create', callId: 'c', toolCall: {} as never,
  args: { description: 'a cat walking', duration_seconds: 8, aspect_ratio: '16:9', resolution: '720p' },
});

describe('two videos at once share what is left of the limit', () => {
  it('the one that fits exactly starts, and the other is refused with the first one counted once', async () => {
    const [first, second] = await Promise.all([video(), video()]);
    expect(first.content).toContain('Video generation started');
    expect(second.content).toContain('($25.00 spent of $25.00), so no video was started.');
    expect(asked).toBe(1);
  });
});
