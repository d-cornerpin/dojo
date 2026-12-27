// Pressing Keep on a memory, or correcting its words, counts as a use: the 180-day clean-up leaves it.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../memory/embeddings.js', () => ({
  generateEmbedding: async () => { throw new Error('away'); },
  isEmbeddingBackendUnavailable: () => true, warnEmbeddingBackendAbsentOnce: () => undefined,
}));

import { freshVault, seedEntry, entry, nightsPass } from './helpers/fading-world.js';
import { MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { vaultRouter } from '../../gateway/routes/vault.js';

const put = (id: string, body: unknown) => vaultRouter.request(`/entries/${id}`, {
  method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

afterEach(() => vi.useRealTimers());

describe('a memory the owner keeps or corrects', () => {
  it('is still live at 185 days, when an untouched one is hidden', async () => {
    freshVault('2026-11-20T09:00:00Z');
    for (const id of ['kept', 'edited', 'untouched']) seedEntry(id, MAIN, { created_at: '2026-05-29 09:00:00' });   // 175 days old
    expect((await put('kept', { keep: true })).status).toBe(200);
    expect((await put('edited', { content: 'the corrected words' })).status).toBe(200);
    nightsPass(10);
    expect(['kept', 'edited', 'untouched'].map((id) => entry(id).is_obsolete)).toEqual([0, 0, 1]);
  });
});
