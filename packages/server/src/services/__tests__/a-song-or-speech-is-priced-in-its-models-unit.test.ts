// A finished song priced per second is booked for its seconds, and speech priced per character for its characters.
import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/wake-with-notice.js', () => ({ tellAgentAndWake: vi.fn(), noteJobStartedIn: vi.fn(), takeJobStartedInFailureTurn: () => false }));
vi.mock('../media-delivery.js', () => ({ deliverMedia: vi.fn() }));
vi.mock('../audio-generation.js', () => ({
  generateAudio: async () => ({ ok: true, filePath: '/nowhere/clip.wav', mimeType: 'audio/wav', sizeBytes: 3, durationSeconds: 30, providerId: 'p', inputTokens: 0, outputTokens: 0, latencyMs: 1 }),
}));

const { runMigrations } = await import('../../db/migrations.js');
const { createGenerationJob, enqueueAudioOrMusicJob } = await import('../generation-jobs.js');

async function costOf(kind: 'audio' | 'music', unit: string, price: number): Promise<number | null> {
  mockDb.current!.prepare(`INSERT INTO models (id, provider_id, name, api_model_id, capabilities, is_enabled, pricing_unit, cost_per_unit)
    VALUES (?, 'p', ?, 'x', '[]', 1, ?, ?)`).run(kind, kind, unit, price);
  const id = createGenerationJob({ kind, agentId: 'a1', modelId: kind, providerId: 'p', prompt: 'ten chars.' });
  await enqueueAudioOrMusicJob(id);
  return (mockDb.current!.prepare('SELECT cost_usd FROM generation_jobs WHERE id = ?').get(id) as { cost_usd: number | null }).cost_usd;
}

describe('a finished song or speech', () => {
  it('is priced in the unit its model is priced in', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    mockDb.current.exec("INSERT INTO providers (id, name, type, auth_type) VALUES ('p', 'P', 'openai-compatible', 'api_key')");
    expect(await costOf('music', 'second', 0.1)).toBeCloseTo(3);
    expect(await costOf('audio', 'character', 0.01)).toBeCloseTo(0.1);
  });
});
