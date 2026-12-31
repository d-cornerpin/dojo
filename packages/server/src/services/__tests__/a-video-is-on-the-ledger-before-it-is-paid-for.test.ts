// A video job's charge is in the ledger before its provider is asked, stays when the paid job then fails, and is never counted twice.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../agent/v2/__tests__/helpers/reply-sender.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/wake-with-notice.js', () => ({ tellAgentAndWake: vi.fn(async () => undefined), takeJobStartedInFailureTurn: () => false, noteJobStartedIn: () => undefined }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getProviderCredential: () => 'test-key' }));

import { runMigrations } from '../../db/migrations.js';
import { submitVideoJob } from '../video-generation.js';
import { enqueueVideoJob } from '../video-job-poller.js';
import { openMediaUsd } from '../../costs/tracker.js';
import { getDailySpend } from '../../costs/spend.js';
import { freshReplyDb, testDb, AGENT } from '../../agent/v2/__tests__/helpers/reply-sender.js';

const realFetch = globalThis.fetch;
const ledger = () => testDb().prepare('SELECT cost_usd FROM cost_records').all() as Array<{ cost_usd: number }>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const provider = (answer: (url: string) => Response) => {
  globalThis.fetch = vi.fn(async (input: unknown) => answer(String(input))) as unknown as typeof globalThis.fetch;
};
const submit = () => submitVideoJob({ modelId: 'model', agentId: AGENT, prompt: 'a beach', paramSpec: { params: [] } as never, canonicalParams: { duration: 8 } });

beforeEach(() => {
  freshReplyDb(runMigrations);
  const db = testDb();
  db.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('prov', 'Test', 'openai-compatible', 'https://example.test/api', 'api_key')").run();
  db.prepare("INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, pricing_unit, cost_per_unit) VALUES ('model', 'prov', 'Video', 'api/video', '[\"video_generation\"]', 1, 'second', 0.1)").run();
});

afterEach(() => { globalThis.fetch = realFetch; });

describe('a video is on the ledger before it is paid for', () => {
  it('the charge is written before the provider is asked, and counts once while the job is open', async () => {
    let seen: Array<{ cost_usd: number }> = [];
    provider(() => { seen = ledger(); return json({ id: 'prov-job-1' }); });
    expect((await submit()).ok).toBe(true);
    expect(seen).toEqual([{ cost_usd: 0.8 }]);
    expect(getDailySpend()).toBeCloseTo(0.8);
    expect(openMediaUsd()).toBe(0);
  });

  it('a paid job the provider then fails stays charged', async () => {
    provider((url) => json(url.endsWith('/videos') ? { id: 'prov-job-1' } : { status: 'failed', error: 'render broke' }));
    const sent = await submit();
    if (!sent.ok) throw new Error(sent.error);
    await enqueueVideoJob(sent.jobId);
    expect(ledger()).toEqual([{ cost_usd: 0.8 }]);
  });

  it('a finished job restates its own charge to the length made', async () => {
    provider((url) => url.endsWith('/content') ? new Response(Buffer.from('\0\0\0\x18ftypmp42'))
      : json(url.endsWith('/videos') ? { id: 'prov-job-1' } : { status: 'completed', duration_seconds: 4 }));
    const sent = await submit();
    if (!sent.ok) throw new Error(sent.error);
    await enqueueVideoJob(sent.jobId);
    expect(ledger()).toEqual([{ cost_usd: 0.4 }]);
    expect(getDailySpend()).toBeCloseTo(0.4);
  });

  it('a request the provider turns down, or that never reached it, costs nothing', async () => {
    provider(() => json({ error: 'bad prompt' }, 400));
    expect((await submit()).ok).toBe(false);
    globalThis.fetch = vi.fn(async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); });
    expect((await submit()).ok).toBe(false);
    expect(ledger()).toEqual([{ cost_usd: 0 }, { cost_usd: 0 }]);
    expect(getDailySpend()).toBe(0);
  });

  it.each([
    ['a dropped connection', () => { throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } }); }],
    ['a timeout', () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }],
    ['a gateway that got no answer', () => json({ error: 'upstream timed out' }, 504)],
    ['an unreadable reply', () => new Response('<html>', { status: 200 })],
  ])('a request that may have arrived keeps its charge: %s', async (_how, answer) => {
    provider(answer);
    expect((await submit()).ok).toBe(false);
    expect(ledger()).toEqual([{ cost_usd: 0.8 }]);
  });
});
