// A speech job saves all of the sound the provider sent; a stream that ends early fails the job.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../config/loader.js', async (orig) => ({ ...(await orig<object>()), getProviderCredential: () => 'test-key' }));
vi.mock('../../agent/wake-with-notice.js', () => ({ tellAgentAndWake: vi.fn(async () => undefined), noteJobStartedIn: vi.fn(), takeJobStartedInFailureTurn: () => false }));
vi.mock('../../work/ask-settlement.js', () => ({ settleAskOnAsyncResult: vi.fn(), settleAskOnJobEnded: vi.fn() }));
vi.mock('../../costs/tracker.js', () => ({ recordCost: vi.fn(), clipCharge: () => ({ costUsd: 0 }) }));
const written = vi.hoisted(() => [] as Buffer[]);
vi.mock('../../agent/effects/fs.js', () => ({ existsSync: () => true, mkdirSync: () => undefined, writeFileSync: (_p: string, b: Buffer) => { written.push(b); } }));
vi.mock('../media-delivery.js', () => ({ deliverMedia: vi.fn(async () => undefined), MEDIA_WORD: { audio: 'audio' } }));

import { runMigrations } from '../../db/migrations.js';
import { createGenerationJob, enqueueAudioOrMusicJob } from '../generation-jobs.js';
import { recordCost } from '../../costs/tracker.js';

const realFetch = globalThis.fetch;
beforeEach(() => {
  mockDb.current = new Database(':memory:');
  runMigrations();
  mockDb.current.prepare("INSERT INTO providers (id, name, type, base_url, auth_type) VALUES ('p', 'p', 'openai', 'https://example.com/v1', 'api_key')").run();
  mockDb.current.prepare("INSERT INTO models (id, provider_id, name, api_model_id) VALUES ('m', 'p', 'm', 'tts')").run();
  written.length = 0;
  vi.mocked(recordCost).mockClear();
});
afterEach(() => { mockDb.current?.close(); globalThis.fetch = realFetch; });

async function narrate(pieces: Buffer[], done: boolean): Promise<string> {
  const lines = pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { audio: { data: p.toString('base64') } } }] })}\n\n`);
  if (done) lines.push('data: [DONE]\n\n');
  globalThis.fetch = vi.fn(async () => new Response(lines.join(''))) as unknown as typeof fetch;
  const id = createGenerationJob({ kind: 'audio', agentId: 'a1', modelId: 'm', providerId: 'p', prompt: 'hello' });
  await enqueueAudioOrMusicJob(id);
  return (mockDb.current!.prepare('SELECT status FROM generation_jobs WHERE id = ?').get(id) as { status: string }).status;
}

describe('a narration is saved whole or not at all', () => {
  it('pieces the provider encoded one by one all reach the file', async () => {
    const pieces = [Buffer.from([1, 2, 3, 4]), Buffer.from([5, 6, 7, 8])];
    expect(await narrate(pieces, true)).toBe('succeeded');
    expect(written[0].subarray(44)).toEqual(Buffer.concat(pieces));
  });

  it('a stream that ends without the provider saying it was done fails the job', async () => {
    expect(await narrate([Buffer.from([1, 2, 3, 4])], false)).toBe('failed');
    expect(written).toHaveLength(0);
    expect(recordCost).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'p', requestType: 'audio_generation' }));
  });
});
