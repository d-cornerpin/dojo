// Every periodic obligation sweep is registered in the one reaper, with its cadence.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../db/connection.js', () => ({ getDb: () => { throw new Error('no database in this test'); }, closeDb: vi.fn() }));

import { REAPER_KINDS, REAPER_BASE_TICK_MS } from '../work-reaper.js';

describe('T9 — every obligation sweep routes through the one reaper', () => {
  it('each registered kind declares a cadence on a multiple of the base tick', () => {
    expect(REAPER_KINDS.length).toBeGreaterThan(0);
    for (const k of REAPER_KINDS) {
      expect(k.everyMs, `${k.id}: cadence must be positive`).toBeGreaterThan(0);
      expect(k.everyMs % REAPER_BASE_TICK_MS, `${k.id}: ${k.everyMs} is not a multiple of the base tick`).toBe(0);
      expect(typeof k.run).toBe('function');
    }
  });

  it('kind ids are unique — one owner per job', () => {
    const ids = REAPER_KINDS.map((k) => k.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
