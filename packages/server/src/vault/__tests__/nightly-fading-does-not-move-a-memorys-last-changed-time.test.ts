// A memory's last changed time moves only when someone changes it or when it is hidden: the nightly
// decay and the auto-unpin keep their hands off updated_at.
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('../../work/done/__tests__/helpers/done-db.js')).connectionMock());
vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

import { freshVault, seedEntry, entry } from './helpers/fading-world.js';
import { runEngineMaintenance } from '../memory-fading.js';
import { updateEntry } from '../store.js';
import { MAIN } from '../../work/done/__tests__/helpers/decision-world.js';
import { doneDb } from '../../work/done/__tests__/helpers/done-db.js';

afterEach(() => vi.useRealTimers());

// SQLite's datetime('now') is the real clock, not the faked Date, so a stamped-now check compares
// against the seeded value rather than against a time.
const OLD = '2026-01-01 00:00:00';
const EDITED_AT = '2026-02-09 08:00:00';

describe('the nightly fading does not move a memory last changed time', () => {
  it('a memory that only decays keeps its last changed time', () => {
    freshVault('2026-02-10T00:00:00Z');
    seedEntry('fading-unused', MAIN, { created_at: OLD, updated_at: OLD });
    runEngineMaintenance();
    expect(entry('fading-unused').confidence).toBeCloseTo(0.9);
    expect(entry('fading-unused').last_decayed_at).not.toBeNull();
    expect(entry('fading-unused').updated_at).toBe(OLD);
  });

  it('a pinned memory the clean-up unpins keeps its last changed time', () => {
    freshVault('2026-03-12T00:00:00Z');
    seedEntry('pinned-old', MAIN, { is_pinned: 1, created_at: OLD, updated_at: OLD });
    runEngineMaintenance();
    expect(entry('pinned-old').is_pinned).toBe(0);
    expect(entry('pinned-old').updated_at).toBe(OLD);
  });

  it('a memory the clean-up hides moves its last changed time', () => {
    freshVault('2026-02-10T00:00:00Z');
    seedEntry('faded-out', MAIN, { confidence: 0.05, created_at: OLD, updated_at: OLD });
    runEngineMaintenance();
    expect(entry('faded-out').is_obsolete).toBe(1);
    expect(entry('faded-out').updated_at).not.toBe(OLD);
  });

  it('a memory edited through updateEntry keeps the edit time through a decay pass', () => {
    freshVault('2026-02-10T00:00:00Z');
    seedEntry('edited', MAIN, { created_at: OLD, updated_at: OLD });
    updateEntry('edited', { confidence: 0.8 });
    expect(entry('edited').updated_at).not.toBe(OLD);
    doneDb().prepare('UPDATE vault_entries SET updated_at = ? WHERE id = ?').run(EDITED_AT, 'edited');
    runEngineMaintenance();
    expect(entry('edited').last_decayed_at).not.toBeNull();
    expect(entry('edited').updated_at).toBe(EDITED_AT);
  });
});
