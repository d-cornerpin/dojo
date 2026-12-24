// After an older version of a memory is brought back, deleting the memory still removes every earlier version.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).distinctEmbeddingsMock());

import { freshVault, seedEntry } from './helpers/fading-world.js';
import { MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { deleteEntry, restoreEntry } from '../store.js';

afterEach(() => vi.useRealTimers());

describe('a deleted memory takes every earlier version', () => {
  it('leaves nothing behind after the middle version was brought back', () => {
    freshVault('2026-11-20T09:00:00Z');
    seedEntry('first', MAIN, { is_obsolete: 1, superseded_by: 'second' });
    seedEntry('second', MAIN, { is_obsolete: 1, superseded_by: 'third' });
    seedEntry('third', MAIN);
    restoreEntry('second');
    deleteEntry('third');
    expect(doneDb().prepare('SELECT id FROM vault_entries').all()).toEqual([]);
  });
});
