// A free model that breaks off mid-answer is followed by another: the caller is told to drop what was streamed before
// the next one is dialled, so two half answers are never joined.
import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';

const mockDb = { current: null as Database.Database | null };
vi.mock('../../db/connection.js', () => ({ getDb: () => mockDb.current!, getDbPath: () => ':memory:' }));
vi.mock('../../gateway/ws.js', () => ({ broadcast: vi.fn(), stampPersistedRow: (e: unknown) => e }));

import { runMigrations } from '../../db/migrations.js';
import { redirectToAFreeModel } from '../budget-redirect.js';

beforeEach(() => { mockDb.current = new Database(':memory:'); runMigrations(); });
afterEach(() => { mockDb.current?.close(); mockDb.current = null; });

it('drops the failed model\'s words before the next one speaks', async () => {
  const check = { allowed: false, freeModelFallbacks: ['one', 'two'].map((modelId) => ({ modelId, modelName: modelId, providerId: 'local' })) };
  let heard = '';
  await redirectToAFreeModel({ agentId: 'a1', modelId: 'm-paid', onChunk: (c: string) => { heard += c; }, onDiscard: () => { heard = ''; } } as never, check as never,
    async (p) => {
      p.onChunk!(p.modelId === 'one' ? 'It is fine to ' : 'Do not park there.');
      if (p.modelId === 'one') throw new Error('the stream broke');
      return { content: 'Do not park there.' } as never;
    });
  expect(heard).toBe('Do not park there.');
});
