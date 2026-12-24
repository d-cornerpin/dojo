// Pinning an old memory counts as a use of it, so the same night's clean-up neither unpins nor hides it.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { freshVault, seedEntry, entry, nightsPass } from './helpers/fading-world.js';
import { MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { updateEntry } from '../store.js';

afterEach(() => vi.useRealTimers());

describe('a new pin survives the nightly clean-up', () => {
  it('keeps the pin and the memory', () => {
    freshVault('2026-11-20T09:00:00Z');
    seedEntry('old', MAIN, { created_at: '2026-01-05 10:00:00' });
    updateEntry('old', { isPinned: true });
    nightsPass(1);
    expect(entry('old')).toMatchObject({ is_pinned: 1, is_obsolete: 0 });
  });
});
