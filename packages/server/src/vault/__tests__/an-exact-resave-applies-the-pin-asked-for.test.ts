// Saving a fact again word for word with a pin, a permanent mark or a new tag puts them on the saved entry.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
// The same words always give the same vector, as a real embedding model does.
vi.mock('../../memory/embeddings.js', () => ({ generateEmbedding: async () => new Float32Array([1, 0, 0, 0]) }));

import { freshVault } from './helpers/fading-world.js';
import { MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';
import { executeVaultRemember } from '../tools.js';

afterEach(() => vi.useRealTimers());

const FACT = 'Spare key: blue binder, hall shelf.';

describe('an exact resave applies the pin asked for', () => {
  it('pins the one saved entry and says so', async () => {
    freshVault('2026-11-20T09:00:00Z');
    await executeVaultRemember(MAIN, { type: 'fact', content: FACT, tags: ['home'] });
    const answer = await executeVaultRemember(MAIN, { type: 'fact', content: FACT, tags: ['session_context'], pin: true, permanent: true });
    expect(answer).toContain('(pinned, permanent)');
    const rows = doneDb().prepare('SELECT is_pinned, is_permanent, tags FROM vault_entries').all() as Array<{ is_pinned: number; is_permanent: number; tags: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ is_pinned: 1, is_permanent: 1 });
    expect(JSON.parse(rows[0].tags)).toEqual(['home', 'session_context']);
  });
});
