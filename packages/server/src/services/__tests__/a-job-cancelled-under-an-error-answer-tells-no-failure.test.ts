// Stop pressed while the sound provider is answering with an error: the job stays cancelled and nobody is told it failed.

import { describe, it, expect, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const tell = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../agent/wake-with-notice.js', () => ({ tellAgentAndWake: tell, noteJobStartedIn: vi.fn(), takeJobStartedInFailureTurn: () => false }));
vi.mock('../../work/ask-settlement.js', () => ({ settleAskOnAsyncResult: vi.fn(), settleAskOnJobEnded: vi.fn() }));
const cancel = vi.hoisted(() => ({ run: () => {} }));
vi.mock('../audio-generation.js', () => ({
  generateAudio: async () => { cancel.run(); return { ok: false, error: 'Audio provider returned HTTP 500: ', code: 'HTTP_ERROR' }; },
}));

import { runMigrations } from '../../db/migrations.js';
import { createGenerationJob, enqueueAudioOrMusicJob, setCancelled } from '../generation-jobs.js';

describe('a job cancelled under an error answer', () => {
  it('sends no failure notice', async () => {
    mockDb.current = new Database(':memory:');
    runMigrations();
    const id = createGenerationJob({ kind: 'audio', agentId: 'a1', modelId: 'm', providerId: 'p', prompt: 'hello' });
    cancel.run = () => { setCancelled(id); };
    await enqueueAudioOrMusicJob(id);
    expect(tell).not.toHaveBeenCalled();
  });
});
