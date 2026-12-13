// An agent that still passes mode: exact to vault_search is not refused: it gets the one merged answer.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { freshVault, seedEntry } from './helpers/fading-world.js';
import { call, MAIN } from '../../work/done/__tests__/helpers/decision-world.js';

describe('vault_search with a leftover mode argument', () => {
  it('is not refused and lists the entry', async () => {
    freshVault('2026-11-20T09:00:00Z');
    seedEntry('gate-1', MAIN, { content: 'Gate code 4417 for the fictional side entrance' });
    const r = await call(MAIN, 'vault_search', { query: '4417', mode: 'exact' });
    expect(r.isError).toBe(false);
    expect(r.content).toContain('gate-1');
  });
});
